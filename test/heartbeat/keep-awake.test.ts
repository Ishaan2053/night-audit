import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  programFinder,
  startKeepAwake,
  systemAwakeProbes,
  windowsScript,
  type AwakeChild,
  type AwakeSpawnOptions,
  type KeepAwakeProbes,
} from "../../src/heartbeat/keep-awake.ts";

const NOW = new Date("2026-12-19T22:00:00Z");
const UNTIL = new Date("2026-12-20T04:00:00Z");
const WSL_KERNEL = "6.6.87.2-microsoft-standard-WSL2\n";

interface Spawned {
  file: string;
  args: readonly string[];
  options: AwakeSpawnOptions;
}

class FakeChild implements AwakeChild {
  kills = 0;
  unrefs = 0;
  errorListeners = 0;
  readonly pid: number | undefined;
  readonly killError: Error | undefined;
  constructor(pid: number | undefined, killError?: Error) {
    this.pid = pid;
    this.killError = killError;
  }
  kill(): boolean {
    this.kills += 1;
    if (this.killError !== undefined) throw this.killError;
    return true;
  }
  unref(): void {
    this.unrefs += 1;
  }
  on(): this {
    this.errorListeners += 1;
    return this;
  }
}

function fakeProbes(options: { kernel?: string | undefined; programs?: string[]; child?: FakeChild; spawnError?: Error } = {}) {
  const spawned: Spawned[] = [];
  const child = options.child ?? new FakeChild(4242);
  const programs = options.programs ?? [];
  const probes: KeepAwakeProbes = {
    readText: (path) => (path === "/proc/sys/kernel/osrelease" ? options.kernel : undefined),
    findProgram: (name) => (programs.includes(name) ? `/bin/${name}` : undefined),
    spawn: (file, args, spawnOptions) => {
      if (options.spawnError !== undefined) throw options.spawnError;
      spawned.push({ file, args, options: spawnOptions });
      return child;
    },
    pid: 1234,
    now: () => NOW,
  };
  return { probes, spawned, child };
}

describe("startKeepAwake", () => {
  it("runs the PowerShell loop in WSL until ten minutes after the planned end", () => {
    const { probes, spawned } = fakeProbes({ kernel: WSL_KERNEL, programs: ["powershell.exe", "systemd-inhibit"] });
    expect(startKeepAwake({ until: UNTIL, platform: "linux", probes }).method).toBe("windows");
    const deadline = UNTIL.getTime() + 10 * 60_000;
    expect(spawned).toEqual([
      {
        file: "/bin/powershell.exe",
        args: ["-NoProfile", "-NonInteractive", "-Command", windowsScript(new Date(deadline))],
        options: { detached: false, stdio: "ignore", timeout: 6 * 3_600_000 + 15 * 60_000 },
      },
    ]);
    const script = spawned[0]?.args[3] ?? "";
    expect(script).toContain("SetThreadExecutionState(uint esFlags)");
    expect(script).toContain("Add-Type -MemberDefinition");
    expect(script).toContain(`FromUnixTimeMilliseconds(${String(deadline)})`);
    expect(script).toContain("SetThreadExecutionState(1); Start-Sleep -Seconds 30");
  });

  it("uses systemd-inhibit in WSL without powershell.exe, and on other Linux", () => {
    for (const kernel of [WSL_KERNEL, "6.8.0-45-generic\n", undefined]) {
      const { probes, spawned } = fakeProbes({ kernel, programs: ["systemd-inhibit"] });
      expect(startKeepAwake({ until: UNTIL, platform: "linux", probes }).method).toBe("systemd-inhibit");
      expect(spawned.map(({ file, args }) => [file, ...args])).toEqual([
        ["/bin/systemd-inhibit", "--what=sleep:idle", "--why=Night Audit run", "--mode=block", "sleep", String(6 * 3600)],
      ]);
    }
  });

  it("does not use powershell.exe outside WSL", () => {
    const { probes, spawned } = fakeProbes({ kernel: "6.8.0-45-generic\n", programs: ["powershell.exe"] });
    expect(startKeepAwake({ until: UNTIL, platform: "linux", probes })).toMatchObject({ method: "none", reason: "no tool found" });
    expect(spawned).toEqual([]);
  });

  it("waits for the run with caffeinate on macOS", () => {
    const { probes, spawned, child } = fakeProbes({ programs: ["caffeinate", "systemd-inhibit"] });
    expect(startKeepAwake({ until: UNTIL, platform: "darwin", probes }).method).toBe("caffeinate");
    expect(spawned.map(({ file, args }) => [file, ...args])).toEqual([["/bin/caffeinate", "-i", "-w", "1234"]]);
    expect(child).toMatchObject({ unrefs: 1, errorListeners: 1 });
  });

  it("gives none without a tool, or on another platform", () => {
    expect(startKeepAwake({ until: UNTIL, platform: "darwin", probes: fakeProbes().probes })).toMatchObject({ method: "none", reason: "no tool found" });
    expect(startKeepAwake({ until: UNTIL, platform: "linux", probes: fakeProbes({ kernel: WSL_KERNEL }).probes }).method).toBe("none");
    const win = fakeProbes({ programs: ["caffeinate", "systemd-inhibit", "powershell.exe"] });
    expect(startKeepAwake({ until: UNTIL, platform: "win32", probes: win.probes }).method).toBe("none");
    expect(win.spawned).toEqual([]);
  });

  it("gives none, not an error, when spawning fails", () => {
    const thrown = fakeProbes({ programs: ["caffeinate"], spawnError: new Error("spawn EACCES") });
    expect(startKeepAwake({ until: UNTIL, platform: "darwin", probes: thrown.probes })).toMatchObject({ method: "none", reason: "spawn EACCES" });
    const noPid = fakeProbes({ programs: ["caffeinate"], child: new FakeChild(undefined) });
    const awake = startKeepAwake({ until: UNTIL, platform: "darwin", probes: noPid.probes });
    expect(awake).toMatchObject({ method: "none", reason: "could not start /bin/caffeinate" });
    expect(() => {
      awake.stop();
    }).not.toThrow();
  });

  it("stops the child, and does not throw when it is already dead", () => {
    const alive = fakeProbes({ programs: ["caffeinate"] });
    startKeepAwake({ until: UNTIL, platform: "darwin", probes: alive.probes }).stop();
    expect(alive.child.kills).toBe(1);
    const dead = fakeProbes({ programs: ["caffeinate"], child: new FakeChild(99, new Error("kill ESRCH")) });
    const awake = startKeepAwake({ until: UNTIL, platform: "darwin", probes: dead.probes });
    expect(() => {
      awake.stop();
      awake.stop();
    }).not.toThrow();
  });

  it("sleeps at least a second and lives at least a minute when the planned end has passed", () => {
    const { probes, spawned } = fakeProbes({ programs: ["systemd-inhibit"] });
    startKeepAwake({ until: new Date(NOW.getTime() - 60_000), platform: "linux", probes });
    expect(spawned[0]?.args.at(-1)).toBe("1");
    expect(spawned[0]?.options.timeout).toBe(14 * 60_000);
  });
});

describe("programFinder", () => {
  let dir: string | undefined;
  afterEach(() => {
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  });

  it("finds an executable in an absolute PATH entry and skips relative ones", () => {
    dir = mkdtempSync(join(tmpdir(), "keep-awake-"));
    const bin = join(dir, "bin");
    mkdirSync(bin);
    writeFileSync(join(bin, "night-audit-fake-tool"), "#!/bin/sh\n", { mode: 0o755 });
    writeFileSync(join(bin, "night-audit-plain-file"), "", { mode: 0o644 });
    expect(programFinder(`relative/bin::${bin}`)("night-audit-fake-tool")).toBe(join(bin, "night-audit-fake-tool"));
    expect(programFinder(bin)("night-audit-plain-file")).toBeUndefined();
    expect(programFinder(undefined)("night-audit-fake-tool")).toBeUndefined();
  });

  it("reads files for the system probes without throwing", () => {
    const probes = systemAwakeProbes("", () => NOW);
    expect(probes.readText("/no/such/file")).toBeUndefined();
    expect(probes.now()).toBe(NOW);
    expect(probes.pid).toBe(process.pid);
  });
});
