import { readdirSync, readFileSync, readlinkSync, realpathSync } from "node:fs";
import { readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, sep } from "node:path";
import type { Clock } from "../clock.ts";
import type { Git } from "../git/command.ts";
import { WORKTREE_DIR } from "../git/worktree.ts";
import { PROMPT_DIR } from "../pipeline/ask-tirion.ts";
import { TEMP_PREFIX, tempOwner } from "../temp-name.ts";

/** A younger temp folder without a pid in its name can belong to something that is alive. */
const TEMP_MAX_AGE_MS = 60 * 60_000;
/** How long a process group has after SIGTERM before it gets SIGKILL. */
const TERM_WAIT_MS = 10_000;
const POLL_MS = 250;

/** One process, as read from `/proc`. */
export interface Proc {
  pid: number;
  pgid: number;
  /** The working directory. Undefined when it cannot be read: Tirion hides its own. */
  cwd: string | undefined;
  /** The command line. Never log it: arguments can hold secrets. */
  args: readonly string[];
}

/** The processes of the machine. Injected, so that no test kills a real process. */
export interface ProcessTable {
  list(): Proc[];
  /** Whether a process has this pid. Works without `/proc`, unlike `list`. */
  isAlive(pid: number): boolean;
  /** Sends `signal` to the process group. Throws like `process.kill`. */
  kill(pgid: number, signal: NodeJS.Signals): void;
}

/** What a restart cleaned up after the run before. */
export interface LeftoverReport {
  processes: number;
  tempDirs: number;
  worktrees: number;
}

export interface LeftoverDeps {
  /** The audited repository. */
  repo: string;
  /** git in the repository. */
  git: Git;
  clock: Clock;
  log: (line: string) => void;
  processes: ProcessTable;
  platform: NodeJS.Platform;
  /** Where the temp folders are, `os.tmpdir()`. Undefined leaves them alone. */
  tmpDir: string | undefined;
  /** The current user. */
  uid: number | undefined;
  /** This process and its parent, which are never touched. */
  self: { pid: number; ppid: number };
}

/** A pid that is gone, or that is not ours: the cleanup goes on without it. */
function isSkippable(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  return code === "ESRCH" || code === "EPERM";
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Linux shows the working directory of a removed folder with this suffix. */
function cleanCwd(link: string): string {
  return link.endsWith(" (deleted)") ? link.slice(0, -" (deleted)".length) : link;
}

/** Fields after the command name, which is in parentheses and can contain spaces. */
function pgidOf(stat: string): number {
  return Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[2]);
}

function readCwd(pid: number): string | undefined {
  try {
    return cleanCwd(readlinkSync(`/proc/${String(pid)}/cwd`));
  } catch {
    return undefined;
  }
}

/** Each argument in `/proc/<pid>/cmdline` ends with a NUL byte. */
function argsOf(cmdline: string): string[] {
  return (cmdline.endsWith("\0") ? cmdline.slice(0, -1) : cmdline).split("\0");
}

function readProc(pid: number): Proc[] {
  try {
    const pgid = pgidOf(readFileSync(`/proc/${String(pid)}/stat`, "utf8"));
    const args = argsOf(readFileSync(`/proc/${String(pid)}/cmdline`, "utf8"));
    return [{ pid, pgid, cwd: readCwd(pid), args }];
  } catch {
    // Gone since the listing, or hidden from this user.
    return [];
  }
}

/** The process table of Linux, from `/proc`. */
export const procTable: ProcessTable = {
  list: () =>
    readdirSync("/proc")
      .filter((name) => /^\d+$/.test(name))
      .flatMap((name) => readProc(Number(name))),
  isAlive: (pid) => {
    try {
      // Signal 0 only checks.
      process.kill(pid, 0);
      return true;
    } catch (error) {
      // EPERM is a process of another user.
      return (error as NodeJS.ErrnoException).code !== "ESRCH";
    }
  },
  kill: (pgid, signal) => {
    process.kill(-pgid, signal);
  },
};

function realDir(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

function isInside(path: string, dir: string): boolean {
  return path === dir || path.startsWith(`${dir}${sep}`);
}

/** `--prompt @<file>` with a file inside `prompts`, as `src/tirion/run.ts` starts Tirion. */
function hasPromptIn(args: readonly string[], prompts: string): boolean {
  return args.some((arg, index) => {
    if (args[index - 1] !== "--prompt" || !arg.startsWith("@")) return false;
    const file = arg.slice(1);
    return isAbsolute(file) && isInside(realDir(dirname(file)), prompts);
  });
}

/**
 * Works inside `.nightaudit/worktrees/` or the temp folder of a process that is not in `all`, or is a
 * Tirion with a prompt file of this repository. A temp folder without a pid in its name never counts.
 */
function leftoverTest(deps: LeftoverDeps, all: readonly Proc[]): (proc: Proc) => boolean {
  const pids = new Set(all.map(({ pid }) => pid));
  const worktrees = realDir(join(deps.repo, WORKTREE_DIR));
  const prompts = realDir(join(deps.repo, PROMPT_DIR));
  const tmp = deps.tmpDir === undefined ? undefined : realDir(deps.tmpDir);
  const isOrphaned = (cwd: string): boolean => {
    if (tmp === undefined || !isInside(cwd, tmp)) return false;
    const owner = tempOwner(cwd.slice(tmp.length + 1).split(sep)[0] ?? "");
    return owner !== undefined && !pids.has(owner);
  };
  return ({ cwd, args }) => (cwd !== undefined && (isInside(cwd, worktrees) || isOrphaned(cwd))) || hasPromptIn(args, prompts);
}

/** The process groups to stop, without those of this process and its parent. */
function leftoverGroups(deps: LeftoverDeps, all: readonly Proc[]): Map<number, number> {
  const { pid, ppid } = deps.self;
  const isLeftover = leftoverTest(deps, all);
  const ours = new Set(all.filter((proc) => proc.pid === pid || proc.pid === ppid).map(({ pgid }) => pgid));
  const groups = new Map<number, number>();
  for (const proc of all) {
    if (proc.pid === pid || proc.pid === ppid || !isLeftover(proc)) continue;
    if (ours.has(proc.pgid) || proc.pgid <= 1) {
      deps.log(`left process ${String(proc.pid)} running: its process group is that of this run`);
      continue;
    }
    groups.set(proc.pgid, (groups.get(proc.pgid) ?? 0) + 1);
  }
  return groups;
}

/** Sends the signal to each group. Returns the groups that got it. */
function signal(deps: LeftoverDeps, groups: readonly number[], name: NodeJS.Signals): number[] {
  return groups.filter((pgid) => {
    try {
      deps.processes.kill(pgid, name);
      return true;
    } catch (error) {
      if (!isSkippable(error)) throw error;
      deps.log(`skipped process group ${String(pgid)} of the last run: ${message(error)}`);
      return false;
    }
  });
}

/** Waits until no process of the groups is left, for up to 10 s. Returns those still alive. */
async function waitForGroups(deps: LeftoverDeps, groups: readonly number[]): Promise<number[]> {
  const end = deps.clock.now().getTime() + TERM_WAIT_MS;
  for (;;) {
    const alive = new Set(deps.processes.list().map(({ pgid }) => pgid));
    const left = groups.filter((pgid) => alive.has(pgid));
    if (left.length === 0 || deps.clock.now().getTime() >= end) return left;
    await deps.clock.sleep(POLL_MS);
  }
}

/** Stops what the killed run left running: SIGTERM, then SIGKILL after 10 s. Returns the processes. */
async function stopProcesses(deps: LeftoverDeps): Promise<number> {
  if (deps.platform !== "linux") {
    deps.log("not looking for processes of the last run: there is no /proc on this system");
    return 0;
  }
  const groups = leftoverGroups(deps, deps.processes.list());
  const termed = signal(deps, [...groups.keys()], "SIGTERM");
  if (termed.length === 0) return 0;
  signal(deps, await waitForGroups(deps, termed), "SIGKILL");
  return termed.reduce((sum, pgid) => sum + (groups.get(pgid) ?? 0), 0);
}

async function isStaleTempDir(deps: LeftoverDeps, path: string): Promise<boolean> {
  const info = await stat(path);
  const age = deps.clock.now().getTime() - info.mtimeMs;
  return info.isDirectory() && info.uid === deps.uid && age > TEMP_MAX_AGE_MS;
}

function hasLiveOwner(deps: LeftoverDeps, name: string): boolean {
  const owner = tempOwner(name);
  return owner !== undefined && deps.processes.isAlive(owner);
}

/** Removes the `nightaudit-*` temp folders of this user that are older than an hour and whose process is gone. */
async function removeTempDirs(deps: LeftoverDeps): Promise<number> {
  const { tmpDir } = deps;
  if (tmpDir === undefined) return 0;
  let removed = 0;
  for (const name of await readdir(tmpDir)) {
    if (!name.startsWith(TEMP_PREFIX) || hasLiveOwner(deps, name)) continue;
    const path = join(tmpDir, name);
    try {
      if (!(await isStaleTempDir(deps, path))) continue;
      await rm(path, { recursive: true, force: true, maxRetries: 3 });
      removed += 1;
    } catch (error) {
      deps.log(`could not remove the temp folder ${path}: ${message(error)}`);
    }
  }
  return removed;
}

function knownWorktrees(porcelain: string): Set<string> {
  const paths = porcelain.split("\n").filter((line) => line.startsWith("worktree "));
  return new Set(paths.map((line) => realDir(line.slice("worktree ".length))));
}

async function listDir(path: string): Promise<string[]> {
  try {
    return await readdir(path);
  } catch {
    return [];
  }
}

/**
 * `git worktree prune`, then removes the folders under `.nightaudit/worktrees/` that git no longer
 * knows. Returns the folders removed.
 */
async function removeWorktrees({ git, repo }: LeftoverDeps): Promise<number> {
  await git.run(["worktree", "prune"]);
  const known = knownWorktrees(await git.run(["worktree", "list", "--porcelain"]));
  const root = realDir(join(repo, WORKTREE_DIR));
  let removed = 0;
  for (const name of await listDir(root)) {
    const path = join(root, name);
    if (known.has(path)) continue;
    await rm(path, { recursive: true, force: true, maxRetries: 3 });
    removed += 1;
  }
  return removed;
}

/** Runs one part; the audit is worth more than its cleanup. */
async function part(deps: LeftoverDeps, what: string, work: (deps: LeftoverDeps) => Promise<number>): Promise<number> {
  try {
    return await work(deps);
  } catch (error) {
    deps.log(`could not clean up the ${what} of the last run: ${message(error)}`);
    return 0;
  }
}

/** `cleaned up after the last run: N processes, N temp folders, N worktrees` */
export function cleanedText({ processes, tempDirs, worktrees }: LeftoverReport): string {
  return `cleaned up after the last run: ${String(processes)} processes, ${String(tempDirs)} temp folders, ${String(worktrees)} worktrees`;
}

export function hasCleaned({ processes, tempDirs, worktrees }: LeftoverReport): boolean {
  return processes + tempDirs + worktrees > 0;
}

/**
 * Stops the processes that a killed run left running, then removes its temp folders and worktrees.
 * Call this only while holding the ledger lock, so that no run that is alive loses its work.
 */
export async function cleanLeftovers(deps: LeftoverDeps): Promise<LeftoverReport> {
  // Processes first: they would keep writing in the folders.
  const processes = await part(deps, "processes", stopProcesses);
  const tempDirs = await part(deps, "temp folders", removeTempDirs);
  const worktrees = await part(deps, "worktrees", removeWorktrees);
  const report = { processes, tempDirs, worktrees };
  if (hasCleaned(report)) deps.log(cleanedText(report));
  return report;
}

/** Finds no process. */
export const noProcesses: ProcessTable = { list: () => [], isAlive: () => false, kill: () => undefined };

/**
 * Set by the test suite, whose tests run side by side in `nightaudit-*` temp folders: a run in a test
 * must not stop the git of another test, nor remove its folders. Worktrees are still cleaned.
 */
export const KEEP_LEFTOVERS_ENV = "NIGHTAUDIT_KEEP_LEFTOVERS";

/** The deps of a real run, in the repository of `git`. */
export function systemLeftoverDeps(git: Git, clock: Clock, log: (line: string) => void): LeftoverDeps {
  if (process.env[KEEP_LEFTOVERS_ENV] === "1") return { ...realDeps(git, clock, log), processes: noProcesses, tmpDir: undefined, platform: "linux" };
  return realDeps(git, clock, log);
}

function realDeps(git: Git, clock: Clock, log: (line: string) => void): LeftoverDeps {
  return {
    repo: git.dir,
    git,
    clock,
    log,
    processes: procTable,
    platform: process.platform,
    tmpDir: tmpdir(),
    uid: process.getuid?.(),
    self: { pid: process.pid, ppid: process.ppid },
  };
}
