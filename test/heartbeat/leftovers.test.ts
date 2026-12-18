import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Git } from "../../src/git/command.ts";
import {
  cleanedText,
  cleanLeftovers,
  KEEP_LEFTOVERS_ENV,
  procTable,
  systemLeftoverDeps,
  type LeftoverDeps,
  type Proc,
  type ProcessTable,
} from "../../src/heartbeat/leftovers.ts";
import { TempRepo } from "../git/temp-repo.ts";
import { FakeClock } from "../replay/fork.ts";

const SELF = { pid: 10, ppid: 9 };
const HOUR = 60 * 60_000;

/** Processes that end on SIGTERM, unless they ignore it. Kills nothing real. */
class FakeProcesses implements ProcessTable {
  readonly kills: [number, NodeJS.Signals][] = [];
  procs: Proc[];
  ignoresTerm = false;
  /** Thrown by `kill`, such as for a pid that vanished. */
  error: NodeJS.ErrnoException | undefined;

  constructor(procs: Proc[]) {
    this.procs = procs;
  }

  list(): Proc[] {
    return this.procs;
  }

  kill(pgid: number, signal: NodeJS.Signals): void {
    if (this.error !== undefined) throw this.error;
    this.kills.push([pgid, signal]);
    if (signal === "SIGKILL" || !this.ignoresTerm) this.procs = this.procs.filter((proc) => proc.pgid !== pgid);
  }
}

function errno(code: string): NodeJS.ErrnoException {
  return Object.assign(new Error(`kill ${code}`), { code });
}

let repo: TempRepo;
let tmp: string;
let worktrees: string;
let clock: FakeClock;
let lines: string[];
let gitCalls: string[][];

beforeEach(() => {
  repo = new TempRepo();
  repo.commit("first");
  tmp = realpathSync(mkdtempSync(join(tmpdir(), "leftovers-test-")));
  worktrees = join(realpathSync(repo.dir), ".nightaudit/worktrees");
  clock = new FakeClock();
  lines = [];
  gitCalls = [];
});
afterEach(() => {
  repo.remove();
  rmSync(tmp, { recursive: true, force: true });
});

function deps(processes: ProcessTable, more: Partial<LeftoverDeps> = {}): LeftoverDeps {
  const git: Git = {
    dir: repo.dir,
    run: (args) => {
      gitCalls.push([...args]);
      return repo.git.run(args);
    },
  };
  return {
    repo: repo.dir,
    git,
    clock,
    log: (line) => lines.push(line),
    processes,
    platform: "linux",
    tmpDir: tmp,
    uid: process.getuid?.(),
    self: SELF,
    ...more,
  };
}

function proc(pid: number, cwd: string, pgid = pid): Proc {
  return { pid, pgid, cwd };
}

describe("cleanLeftovers: processes", () => {
  it("stops a leftover Tirion in a worktree with SIGTERM, and its whole group", async () => {
    const table = new FakeProcesses([proc(SELF.pid, repo.dir), proc(100, join(worktrees, "abc-fixer")), proc(101, join(worktrees, "abc-fixer", "src"), 100)]);
    const report = await cleanLeftovers(deps(table));
    expect(table.kills).toEqual([[100, "SIGTERM"]]);
    expect(report).toEqual({ processes: 2, tempDirs: 0, worktrees: 0 });
    expect(lines).toEqual(["cleaned up after the last run: 2 processes, 0 temp folders, 0 worktrees"]);
  });

  it("sends SIGKILL after 10 s to a group that stays", async () => {
    const table = new FakeProcesses([proc(100, `${join(worktrees, "abc-fixer")} (deleted)`)]);
    table.ignoresTerm = true;
    const start = clock.now().getTime();
    expect((await cleanLeftovers(deps(table))).processes).toBe(1);
    expect(table.kills).toEqual([
      [100, "SIGTERM"],
      [100, "SIGKILL"],
    ]);
    expect(clock.now().getTime() - start).toBe(10_000);
  });

  it("stops StrykerJS in a nightaudit temp folder, and nothing outside the folders", async () => {
    const table = new FakeProcesses([proc(100, join(tmp, "nightaudit-abc", "repo")), proc(200, tmp), proc(300, join(tmp, "other")), proc(400, "/")]);
    await cleanLeftovers(deps(table));
    expect(table.kills).toEqual([[100, "SIGTERM"]]);
  });

  it("never touches this process, its parent, or their process groups", async () => {
    const inside = join(worktrees, "abc-fixer");
    const table = new FakeProcesses([proc(SELF.pid, inside, 50), proc(SELF.ppid, inside, 50), proc(60, inside, 50)]);
    expect(await cleanLeftovers(deps(table))).toEqual({ processes: 0, tempDirs: 0, worktrees: 0 });
    expect(table.kills).toEqual([]);
    expect(lines).toEqual(["left process 60 running: its process group is that of this run"]);
  });

  it("skips a pid that vanished between the listing and the kill, and one that is not ours", async () => {
    for (const code of ["ESRCH", "EPERM"]) {
      const table = new FakeProcesses([proc(100, join(worktrees, "abc-fixer"))]);
      table.error = errno(code);
      lines = [];
      expect((await cleanLeftovers(deps(table))).processes).toBe(0);
      expect(lines).toEqual([`skipped process group 100 of the last run: kill ${code}`]);
    }
  });

  it("reports another error of the kill, and still cleans the folders", async () => {
    const table = new FakeProcesses([proc(100, join(worktrees, "abc-fixer"))]);
    table.error = errno("EINVAL");
    mkdirSync(join(worktrees, "stale"), { recursive: true });
    expect(await cleanLeftovers(deps(table))).toEqual({ processes: 0, tempDirs: 0, worktrees: 1 });
    expect(lines[0]).toBe("could not clean up the processes of the last run: kill EINVAL");
  });

  it("skips the processes on macOS, which has no /proc", async () => {
    const table = new FakeProcesses([proc(100, join(worktrees, "abc-fixer"))]);
    table.list = () => {
      throw new Error("no /proc");
    };
    expect(await cleanLeftovers(deps(table, { platform: "darwin" }))).toEqual({ processes: 0, tempDirs: 0, worktrees: 0 });
    expect(lines).toEqual(["not looking for processes of the last run: there is no /proc on this system"]);
  });
});

describe("cleanLeftovers: temp folders", () => {
  function tempDir(name: string, ageMs: number): string {
    const path = join(tmp, name);
    mkdirSync(join(path, "inner"), { recursive: true });
    const time = new Date(clock.now().getTime() - ageMs);
    utimesSync(path, time, time);
    return path;
  }

  it("removes old nightaudit folders and keeps young ones and those of others", async () => {
    const old = tempDir("nightaudit-old", 2 * HOUR);
    const young = tempDir("nightaudit-young", HOUR / 2);
    const other = tempDir("other-old", 2 * HOUR);
    expect((await cleanLeftovers(deps(new FakeProcesses([])))).tempDirs).toBe(1);
    expect([existsSync(old), existsSync(young), existsSync(other)]).toEqual([false, true, true]);
  });

  it("keeps the folders of another user", async () => {
    const old = tempDir("nightaudit-old", 2 * HOUR);
    const uid = (process.getuid?.() ?? 0) + 1;
    expect((await cleanLeftovers(deps(new FakeProcesses([]), { uid }))).tempDirs).toBe(0);
    expect(existsSync(old)).toBe(true);
  });

  it("leaves the temp folders alone without a temp directory", async () => {
    const old = tempDir("nightaudit-old", 2 * HOUR);
    expect((await cleanLeftovers(deps(new FakeProcesses([]), { tmpDir: undefined }))).tempDirs).toBe(0);
    expect(existsSync(old)).toBe(true);
  });
});

describe("cleanLeftovers: worktrees", () => {
  it("prunes, then removes the folders that git does not know", async () => {
    repo.run("worktree", "add", "--quiet", "--detach", join(worktrees, "known"), "HEAD");
    repo.run("worktree", "add", "--quiet", "--detach", join(worktrees, "deleted"), "HEAD");
    rmSync(join(worktrees, "deleted"), { recursive: true });
    mkdirSync(join(worktrees, "stale", "src"), { recursive: true });
    expect((await cleanLeftovers(deps(new FakeProcesses([])))).worktrees).toBe(1);
    expect(gitCalls).toEqual([
      ["worktree", "prune"],
      ["worktree", "list", "--porcelain"],
    ]);
    expect([existsSync(join(worktrees, "known")), existsSync(join(worktrees, "stale"))]).toEqual([true, false]);
    expect(repo.run("worktree", "list")).not.toContain("deleted");
  });

  it("logs a failing git and goes on", async () => {
    const report = await cleanLeftovers({ ...deps(new FakeProcesses([])), git: { dir: repo.dir, run: () => Promise.reject(new Error("git broke")) } });
    expect(report.worktrees).toBe(0);
    expect(lines).toEqual(["could not clean up the worktrees of the last run: git broke"]);
  });
});

describe("procTable", () => {
  it.skipIf(process.platform !== "linux")("reads this process from /proc", () => {
    const self = procTable.list().find(({ pid }) => pid === process.pid);
    expect(self?.cwd).toBe(realpathSync(process.cwd()));
    expect(self?.pgid).toBeGreaterThan(0);
  });
});

describe("systemLeftoverDeps", () => {
  it("stops no process and keeps the temp folders in the test suite", () => {
    expect(process.env[KEEP_LEFTOVERS_ENV]).toBe("1");
    const { processes, tmpDir, repo: dir } = systemLeftoverDeps(repo.git, clock, () => undefined);
    expect([processes.list(), tmpDir, dir]).toEqual([[], undefined, repo.dir]);
  });
});

describe("cleanedText", () => {
  it("names the counts", () => {
    expect(cleanedText({ processes: 1, tempDirs: 2, worktrees: 3 })).toBe("cleaned up after the last run: 1 processes, 2 temp folders, 3 worktrees");
  });
});
