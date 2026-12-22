import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runDoctor } from "../../src/cli/doctor.ts";
import { runChecks, type Finding } from "../../src/doctor/checks.ts";
import type { LocalProbes } from "../../src/doctor/local.ts";
import { judgeSupply, supplyCheck } from "../../src/doctor/supply.ts";
import { openLedger } from "../../src/ledger/ledger.ts";
import { REPLAY_LEDGER_FILE } from "../../src/replay/replay.ts";
import { saveSource } from "../../src/replay/source.ts";
import { TempFork } from "../replay/fork.ts";
import { FakeTirion } from "../tirion/fake-tirion.ts";

const CONFIG = { mainBranch: "main", scope: { include: ["src/**"], exclude: ["src/generated/**"] } };

let fork: TempFork;
beforeEach(() => {
  fork = new TempFork();
});
afterEach(() => {
  fork.remove();
});

const ledgerPath = (): string => join(fork.clone.dir, REPLAY_LEDGER_FILE);

/** What `nightaudit replay` leaves after its first start: the source in the ledger. */
function startReplay(): void {
  const ledger = openLedger(ledgerPath());
  try {
    saveSource(ledger, { upstream: "upstream/main", from: fork.base });
  } finally {
    ledger.close();
  }
}

function addCode(count: number): void {
  for (let index = 0; index < count; index += 1) {
    fork.upstream.write(`src/file${String(index)}.ts`, `${String(index)}\n`);
    fork.upstream.commit(`code ${String(index)}`);
  }
}

/** Everything that doctor must leave as it was. */
function traces(): unknown {
  return {
    origin: fork.clone.run("--git-dir", fork.origin, "for-each-ref"),
    ledger: readFileSync(ledgerPath(), "hex"),
    worktrees: fork.clone.run("worktree", "list", "--porcelain"),
    branches: fork.clone.run("for-each-ref", "refs/heads"),
  };
}

async function supply(hours?: number): Promise<Finding> {
  const check = supplyCheck({ cwd: fork.clone.dir, config: CONFIG, hours, git: fork.clone.git });
  if (check === undefined) throw new Error("no supply check");
  const [finding] = await runChecks([check]);
  if (finding === undefined) throw new Error("no finding");
  return finding;
}

describe("replay supply", () => {
  it("is no check without a replay ledger", () => {
    expect(supplyCheck({ cwd: fork.clone.dir, config: CONFIG, git: fork.clone.git })).toBeUndefined();
  });

  it("is ok with enough commits, and changes no remote ref, ledger byte or worktree", async () => {
    startReplay();
    addCode(3);
    const before = traces();
    const finding = await supply(0.5);
    expect(finding).toEqual({
      name: "replay supply",
      status: "ok",
      detail: "3 left, 3 clean with code in scope; the 3 clean ones last 1 h 0 min at one per 20m",
    });
    expect(traces()).toEqual(before);
  });

  it("warns when the clean commits last less than --hours", async () => {
    startReplay();
    addCode(3);
    expect(await supply(2)).toMatchObject({ status: "warn", detail: expect.stringContaining("less than 2 h") as unknown });
  });

  it("warns when no commit is left", async () => {
    startReplay();
    expect(await supply()).toMatchObject({ status: "warn", detail: "no commits left to replay", fix: expect.stringContaining("--interval") as unknown });
  });

  it.each(["README.md", "src/generated/api.ts"])("warns when no commit has code in scope, only %s", async (path) => {
    startReplay();
    fork.addUpstream(path);
    expect(await supply()).toMatchObject({ status: "warn", detail: expect.stringContaining("0 clean with code in scope") as unknown });
  });

  it("counts only clean commits", () => {
    const commit = { sha: "a".repeat(40), subject: "s", files: 1, lines: 1 };
    const plan = { applied: 0, skipped: 0, commits: [{ ...commit, pick: "clean" }, { ...commit, pick: "does not apply cleanly: a" }] };
    expect(judgeSupply(plan, undefined).detail).toBe("2 left, 1 clean with code in scope; the 1 clean ones last 20 min at one per 20m");
  });
});

describe("nightaudit doctor on a demo fork", () => {
  const probes: LocalProbes = {
    rename: () => Promise.resolve(),
    freeDisk: () => Promise.resolve(10 * 1024 ** 3),
    memory: () => 8 * 1024 ** 3,
    findProgram: (name) => `/usr/bin/${name}`,
    isIgnored: () => Promise.resolve(true),
    isAlive: () => false,
    nodeVersion: "22.18.0",
    readText: () => undefined,
  };
  let tirion: FakeTirion;
  beforeEach(() => {
    tirion = new FakeTirion();
    writeFileSync(join(fork.clone.dir, "nightaudit.yml"), "repo: acme/shop\nsonar:\n  organization: acme\n  projectKey: acme_shop\n");
  });
  afterEach(() => {
    tirion.remove();
  });

  async function doctor(options: Record<string, string | true> = {}) {
    const out: string[] = [];
    const err: string[] = [];
    const output = { out: (line: string) => out.push(line), err: (line: string) => err.push(line) };
    const deps = { probes, remote: () => undefined, tirion: () => tirion.executable };
    const code = await runDoctor(fork.clone.dir, { SONAR_TOKEN: "sqp_0123456789abcdef" }, output, deps, options);
    return { code, out, err };
  }

  it("fails on a signed-out Tirion and warns about a short supply", async () => {
    tirion.replyDoctor({
      exit: 1,
      result: { schema: 1, command: "doctor.report", data: { ok: false, checks: [{ name: "provider:claude-plan", status: "fail", detail: "not signed in" }] } },
    });
    startReplay();
    addCode(1);
    const { code, out } = await doctor({ hours: "7" });
    expect(code).toBe(1);
    expect(out).toContainEqual(expect.stringMatching(/^FAIL {2}Tirion provider: provider:claude-plan fail: not signed in; not probed$/));
    expect(out).toContainEqual(expect.stringMatching(/^WARN {2}replay supply: .*less than 7 h$/));
  });

  it("shows no supply line without a replay ledger", async () => {
    tirion.replyDoctor({ exit: 0, result: { command: "doctor.report", data: { checks: [{ name: "p", status: "ok" }] } } });
    const { out } = await doctor({ probe: true });
    expect(out.join("\n")).not.toContain("replay supply");
    expect(out).toContainEqual("OK    Tirion provider: p ok (probed)");
    expect(existsSync(ledgerPath())).toBe(false);
  });

  it("rejects a wrong --hours with exit code 2", async () => {
    const { code, err, out } = await doctor({ hours: "lots" });
    expect(code).toBe(2);
    expect(err.join("\n")).toContain("--hours");
    expect(out).toEqual([]);
    expect(tirion.calls).toEqual([]);
  });
});
