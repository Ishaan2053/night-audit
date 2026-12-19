import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runDoctor } from "../../src/cli/doctor.ts";
import type { Env } from "../../src/config/load.ts";
import { runChecks, type Finding } from "../../src/doctor/checks.ts";
import { isNodeSupported, localChecks, readDoctorConfig, systemProbes, type LocalProbes } from "../../src/doctor/local.ts";
import { LEDGER_FILE, openLedger } from "../../src/ledger/ledger.ts";

const GB = 1024 ** 3;
const SHA = "a".repeat(40);
const OTHER_SHA = "b".repeat(40);
const CONFIG = `repo: acme/shop
sonar:
  organization: acme
  projectKey: acme_shop
`;
const ENV: Env = { SONAR_TOKEN: "sqp_0123456789abcdef", NIGHTAUDIT_SLACK_WEBHOOK: "https://hooks.slack.com/services/x" };

function fakeProbes(overrides: Partial<LocalProbes> = {}): LocalProbes {
  return {
    rename: () => Promise.resolve(),
    freeDisk: () => Promise.resolve(10 * GB),
    memory: () => 8 * GB,
    findProgram: (name) => `/usr/bin/${name}`,
    isIgnored: () => Promise.resolve(true),
    isAlive: () => false,
    nodeVersion: "22.18.0",
    readText: () => undefined,
    ...overrides,
  };
}

function errorWithCode(code: string): Error {
  return Object.assign(new Error(`${code}: failed`), { code });
}

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "doctor-"));
  writeFileSync(join(dir, "nightaudit.yml"), CONFIG);
  writeFileSync(join(dir, "package.json"), JSON.stringify({ devDependencies: { vitest: "3.0.0" } }));
  writeFileSync(join(dir, "pnpm-lock.yaml"), "");
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

async function findings(probes: LocalProbes = fakeProbes(), env: Env = ENV): Promise<Finding[]> {
  return runChecks(localChecks(dir, env, readDoctorConfig(dir, env), probes));
}

async function finding(name: string, probes?: LocalProbes, env?: Env): Promise<Finding> {
  const found = (await findings(probes, env)).find((item) => item.name === name);
  if (found === undefined) throw new Error(`no finding ${name}`);
  return found;
}

async function doctor(probes: LocalProbes, env: Env = ENV) {
  const out: string[] = [];
  const output = { out: (line: string) => out.push(line), err: (line: string) => out.push(line) };
  const code = await runDoctor(dir, env, output, { probes, remote: () => undefined, tirion: () => undefined });
  return { code, out };
}

describe("local checks", () => {
  it("are all ok on a fine machine", async () => {
    expect((await findings()).filter(({ status }) => status !== "ok")).toEqual([]);
  });

  it("fail on an invalid config and leave out the checks that need it", async () => {
    writeFileSync(join(dir, "nightaudit.yml"), "repo: [\n");
    const all = await findings();
    expect(all.find(({ name }) => name === "config")).toMatchObject({ status: "fail" });
    expect(all.map(({ name }) => name)).not.toContain("Slack webhook");
    expect(all.map(({ name }) => name)).not.toContain("reports");
  });

  it("fail without SONAR_TOKEN and show it only as set or missing", async () => {
    expect(await finding("SONAR_TOKEN")).toEqual({ name: "SONAR_TOKEN", status: "ok", detail: "set" });
    expect(await finding("SONAR_TOKEN", fakeProbes(), { SONAR_TOKEN: " " })).toMatchObject({ status: "fail", detail: "missing" });
  });

  it("fail on Node below 22.18", async () => {
    expect(await finding("node", fakeProbes({ nodeVersion: "24.1.0" }))).toMatchObject({ status: "ok" });
    expect(await finding("node", fakeProbes({ nodeVersion: "22.17.1" }))).toMatchObject({ status: "fail" });
    expect(isNodeSupported("23.0.0")).toBe(true);
    expect(isNodeSupported("21.99.0")).toBe(false);
  });

  it.each(["git", "gh", "tirion"] as const)("fail when %s is missing", async (program) => {
    const findProgram = (name: string) => {
      if (name === program) throw new Error(`${name} not found`);
      return `/usr/bin/${name}`;
    };
    expect(await finding(program)).toMatchObject({ status: "ok", detail: `/usr/bin/${program}` });
    expect(await finding(program, fakeProbes({ findProgram }))).toMatchObject({ status: "fail", fix: expect.any(String) as string });
  });

  it("fail when the language's tool is missing", async () => {
    const asked: string[] = [];
    const findProgram = (name: string) => {
      asked.push(name);
      if (name === "pnpm") throw new Error("pnpm not found");
      return `/usr/bin/${name}`;
    };
    expect(await finding("language tool")).toMatchObject({ status: "ok", detail: "pnpm: /usr/bin/pnpm" });
    expect(await finding("language tool", fakeProbes({ findProgram }))).toMatchObject({ status: "fail" });
    expect(asked).toContain("pnpm");
  });

  it("look for python3 in a Python project", async () => {
    writeFileSync(join(dir, "nightaudit.yml"), `${CONFIG}language: python\n`);
    expect(await finding("language tool")).toMatchObject({ status: "ok", detail: "python3: /usr/bin/python3" });
  });

  it("fail with under 2 GB free disk", async () => {
    expect(await finding("disk", fakeProbes({ freeDisk: () => Promise.resolve(1.5 * GB) }))).toMatchObject({ status: "fail", detail: "1.5 GB free" });
  });

  it("fail when a rename gives EXDEV, and say to use a normal terminal", async () => {
    const rename = () => Promise.reject(errorWithCode("EXDEV"));
    const result = await finding("rename", fakeProbes({ rename }));
    expect(result).toMatchObject({ status: "fail", fix: "start Night Audit from a normal terminal" });
    expect(result.detail).toContain("sandbox");
    const other = () => Promise.reject(errorWithCode("EACCES"));
    expect(await finding("rename", fakeProbes({ rename: other }))).toMatchObject({ status: "fail", detail: "EACCES: failed" });
  });

  it("warn with under 4 GB memory", async () => {
    expect(await finding("memory", fakeProbes({ memory: () => 3 * GB }))).toMatchObject({ status: "warn" });
  });

  it("warn without a Slack webhook", async () => {
    expect(await finding("Slack webhook")).toMatchObject({ status: "ok", detail: "NIGHTAUDIT_SLACK_WEBHOOK set" });
    expect(await finding("Slack webhook", fakeProbes(), { SONAR_TOKEN: "x" })).toMatchObject({ status: "warn", detail: "NIGHTAUDIT_SLACK_WEBHOOK missing" });
  });

  it("warn when claude is missing only if agents.model is claude-plan", async () => {
    const findProgram = (name: string) => {
      if (name === "claude") throw new Error("claude not found");
      return `/usr/bin/${name}`;
    };
    expect(await finding("claude", fakeProbes({ findProgram }))).toMatchObject({ status: "ok" });
    writeFileSync(join(dir, "nightaudit.yml"), `${CONFIG}agents:\n  model: claude-plan\n`);
    expect(await finding("claude")).toMatchObject({ status: "ok", detail: "/usr/bin/claude" });
    expect(await finding("claude", fakeProbes({ findProgram }))).toMatchObject({ status: "warn" });
  });

  it("warn about parked and queued commits and name retry", async () => {
    const ledger = openLedger(join(dir, LEDGER_FILE));
    ledger.enqueue([SHA, OTHER_SHA]);
    ledger.park(`${SHA}:fixer`, "install failed", { cause: "machine" });
    ledger.close();
    const result = await finding("ledger");
    expect(result).toMatchObject({ status: "warn", detail: "1 parked, 1 queued" });
    expect(result.fix).toContain("nightaudit retry --machine");
    expect(result.fix).toContain("nightaudit run");
  });

  it("name retry with a SHA for a commit parked for its own reasons", async () => {
    const ledger = openLedger(join(dir, LEDGER_FILE));
    ledger.enqueue([SHA]);
    ledger.park(`${SHA}:fixer`, "tests fail");
    ledger.close();
    expect((await finding("ledger")).fix).toBe("'nightaudit retry <sha>' puts a parked commit back");
  });

  it("warn while a run is alive", async () => {
    mkdirSync(join(dir, ".nightaudit"), { recursive: true });
    const beat = { at: "2026-12-18T01:00:00.000Z", pid: 4242, event: "beat", doing: null, queue: 0, parked: 0 };
    writeFileSync(join(dir, ".nightaudit", "run-2026-12-18.log"), `${JSON.stringify(beat)}\n`);
    expect(await finding("run")).toMatchObject({ status: "ok" });
    expect(await finding("run", fakeProbes({ isAlive: (pid) => pid === 4242 }))).toMatchObject({ status: "warn", detail: "a run is alive (pid 4242)" });
  });

  it("warn when the reports are not ignored", async () => {
    const paths: string[] = [];
    const isIgnored = (_cwd: string, path: string) => {
      paths.push(path);
      return Promise.resolve(false);
    };
    expect(await finding("reports", fakeProbes({ isIgnored }))).toMatchObject({ status: "warn", fix: "add 'reports/' to .git/info/exclude" });
    expect(paths).toEqual(["reports/runlog-x.md"]);
  });

  it("asks git whether a path is ignored", async () => {
    await expect(systemProbes.isIgnored(dir, "reports/runlog-x.md")).rejects.toThrow("git check-ignore failed");
    execFileSync("git", ["init", "-q"], { cwd: dir, timeout: 10_000 });
    expect(await systemProbes.isIgnored(dir, "reports/runlog-x.md")).toBe(false);
    writeFileSync(join(dir, ".gitignore"), "reports/\n");
    expect(await systemProbes.isIgnored(dir, "reports/runlog-x.md")).toBe(true);
  });
});

describe("wsl check", () => {
  const KERNEL = "6.6.87.2-microsoft-standard-WSL2";
  const WSLCONFIG = "/mnt/c/Users/ada/.wslconfig";
  const WSL_ENV: Env = { ...ENV, WSLENV: "USERPROFILE/p", USERPROFILE: "/mnt/c/Users/ada" };

  function wslProbes(files: Record<string, string> = {}, read: string[] = []): LocalProbes {
    const all: Record<string, string> = { "/proc/sys/kernel/osrelease": `${KERNEL}\n`, ...files };
    return fakeProbes({
      readText: (path) => {
        read.push(path);
        return all[path];
      },
    });
  }

  async function wsl(probes: LocalProbes, hours?: number, env: Env = WSL_ENV): Promise<Finding | undefined> {
    const found = await runChecks(localChecks(dir, env, readDoctorConfig(dir, env), probes, hours));
    return found.find(({ name }) => name === "wsl");
  }

  it("is not listed outside WSL", async () => {
    const linux = fakeProbes({ readText: (path) => (path === "/proc/sys/kernel/osrelease" ? "6.8.0-45-generic\n" : undefined) });
    expect(await wsl(linux, 7)).toBeUndefined();
    expect(await wsl(fakeProbes(), 7)).toBeUndefined();
  });

  it("is ok with the kernel version without --hours", async () => {
    expect(await wsl(wslProbes())).toEqual({ name: "wsl", status: "ok", detail: `WSL kernel ${KERNEL}` });
    expect(await wsl(fakeProbes({ readText: () => "5.15.0-MICROSOFT-standard" }))).toMatchObject({ status: "ok" });
  });

  it("warns with --hours 7 and says what keeps WSL alive", async () => {
    const result = await wsl(wslProbes(), 7);
    expect(result).toMatchObject({ status: "warn" });
    expect(result?.fix).toContain("keep a WSL terminal open");
    expect(result?.detail).toContain("run --hours keeps Windows awake unless keepAwake: false");
    expect(result?.detail).toContain("a closed lid still puts it to sleep");
    expect(result?.fix).toContain("powercfg /change standby-timeout-ac 0");
    expect(result?.fix).toContain("vmIdleTimeout");
    expect(await wsl(wslProbes(), 1)).toMatchObject({ status: "ok" });
  });

  it("fails when .wslconfig sets a vmIdleTimeout below the hours", async () => {
    const probes = wslProbes({ [WSLCONFIG]: "[wsl2]\nmemory=8GB\nvmIdleTimeout=60000\n" });
    const result = await wsl(probes, 7);
    expect(result).toMatchObject({ status: "fail" });
    expect(result?.detail).toContain("vmIdleTimeout=60000");
    expect(result?.detail).toContain(WSLCONFIG);
    const windowsPath = await wsl(probes, 7, { ...ENV, WSLENV: "USERPROFILE", USERPROFILE: "C:\\Users\\ada" });
    expect(windowsPath).toMatchObject({ status: "fail" });
  });

  it("warns only when the vmIdleTimeout outlasts the run, is off or is in another section", async () => {
    const long = wslProbes({ [WSLCONFIG]: "[wsl2]\nvmIdleTimeout = 36000000\n" });
    expect(await wsl(long, 7)).toMatchObject({ status: "warn" });
    expect(await wsl(wslProbes({ [WSLCONFIG]: "[wsl2]\nvmIdleTimeout=-1\n" }), 7)).toMatchObject({ status: "warn" });
    expect(await wsl(wslProbes({ [WSLCONFIG]: "[experimental]\nvmIdleTimeout=60000\n# vmIdleTimeout=1\n" }), 7)).toMatchObject({ status: "warn" });
  });

  it("does not fail when /mnt/c is missing or the Windows user is unknown", async () => {
    const read: string[] = [];
    expect(await wsl(wslProbes({}, read), 7)).toMatchObject({ status: "warn" });
    expect(read).toContain(WSLCONFIG);
    const unread: string[] = [];
    expect(await wsl(wslProbes({ [WSLCONFIG]: "[wsl2]\nvmIdleTimeout=1\n" }, unread), 7, ENV)).toMatchObject({ status: "warn" });
    expect(unread).toEqual(["/proc/sys/kernel/osrelease"]);
  });

  it("gets --hours from nightaudit doctor", async () => {
    const out: string[] = [];
    const output = { out: (line: string) => out.push(line), err: (line: string) => out.push(line) };
    const deps = { probes: wslProbes(), remote: () => undefined, tirion: () => undefined };
    expect(await runDoctor(dir, WSL_ENV, output, deps, { hours: "7" })).toBe(0);
    expect(out.some((line) => line.startsWith("WARN  wsl:"))).toBe(true);
  });

  it("reads files from disk, and nothing for a missing file", () => {
    expect(systemProbes.readText(join(dir, "package.json"))).toContain("vitest");
    expect(systemProbes.readText(join(dir, "missing"))).toBeUndefined();
  });
});

describe("runDoctor", () => {
  it("prints one line per check, exits 0 with only warnings and 1 with a fail", async () => {
    const warned = await doctor(fakeProbes({ memory: () => GB }));
    expect(warned.code).toBe(0);
    expect(warned.out[0]).toMatch(/^WARN {2}memory:/);
    expect(warned.out.filter((line) => !line.startsWith(" "))).toHaveLength(localChecks(dir, ENV, readDoctorConfig(dir, ENV), fakeProbes()).length);
    expect((await doctor(fakeProbes({ nodeVersion: "20.0.0" }))).code).toBe(1);
  });

  it("never shows a secret", async () => {
    const marker = "MARKER-secret-value-1234567890";
    writeFileSync(join(dir, "nightaudit.yml"), `${CONFIG}report:\n  slackWebhookEnv: MY_HOOK\n`);
    const names = ["GITHUB_TOKEN", "SONAR_TOKEN", "FI_API_KEY", "FI_SECRET_KEY", "NIGHTAUDIT_SLACK_WEBHOOK", "MY_HOOK"];
    const env = Object.fromEntries(names.map((name) => [name, marker]));
    // Probes that echo what they are given put the marker in the output if any reaches them.
    const leak = () => {
      throw new Error(`failed with ${marker}`);
    };
    const { out } = await doctor(fakeProbes({ findProgram: leak, memory: leak }), env);
    expect(out.join("\n")).not.toContain(marker);
    expect(out.join("\n")).toContain("[redacted]");
  });
});
