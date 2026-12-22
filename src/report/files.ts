import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, posix } from "node:path";
import { CommandError, type Git } from "../git/command.ts";
import { fetchBranch, pushCommit, RemoteError, remoteBranch, remoteHead, resolveCommit, type RemoteBranch } from "../git/remote.ts";
import { withWorktree } from "../git/worktree.ts";
import { runLogPath } from "../heartbeat/heartbeat.ts";
import { isNight } from "./night.ts";

/** The local branch of the worktree, never pushed under this name. */
const WORKTREE_BRANCH = "nightaudit/report";

const EXTENSIONS = ["md", "html", "png"] as const;

export interface ReportFile {
  /** Relative to the repository. */
  path: string;
  content: string | Uint8Array;
}

/** Relative to the repository. `dir` is `report.markdownDir`. */
export function reportPath(dir: string, night: string, extension: (typeof EXTENSIONS)[number]): string {
  return posix.join(dir, `${night}.${extension}`);
}

/** Whether the path is one that Night Audit commits its reports or its run log to. */
export function isReportPath(dir: string, path: string): boolean {
  const night = /(\d{4}-\d{2}-\d{2})\.\w+$/.exec(path)?.[1];
  if (night === undefined || !isNight(night)) return false;
  return path === runLogPath(dir, night) || EXTENSIONS.some((extension) => path === reportPath(dir, night, extension));
}

export function writeReportFile(repo: string, path: string, content: string | Uint8Array): void {
  const file = join(repo, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, content);
}

// A type alias, so that the ledger can store it.
export type CommittedReport = { commit: string };

/** Where reports are committed. */
export interface ReportTarget {
  /** `report.branch` */
  branch: string;
  /** The branch that `branch` starts from when the remote does not have it yet. */
  mainBranch: string;
}

/** The commit on the fetched branch that has this file with this text. */
async function findCommitted(git: Git, { ref }: RemoteBranch, path: string, text: string): Promise<CommittedReport | undefined> {
  try {
    if ((await git.run(["show", "--end-of-options", `${ref}:${path}`])) !== text) return undefined;
  } catch (error) {
    // The file does not exist there.
    if (error instanceof CommandError) return undefined;
    throw error;
  }
  return { commit: (await git.run(["log", "--max-count=1", "--format=%H", "--end-of-options", ref, "--", path])).trim() };
}

/** What GitHub says when a branch protection or a ruleset refuses a push. */
const PROTECTED = /protected branch|repository rule/i;

/** Pushes without force. The error of a protected branch says what to do about it. */
async function pushReport(worktree: Git, commit: string, { remote, branch }: RemoteBranch): Promise<void> {
  try {
    await pushCommit(worktree, commit, remote, branch);
  } catch (error) {
    if (!(error instanceof RemoteError && PROTECTED.test(error.message))) throw error;
    const advice = `if ${branch} is protected, set report.branch in nightaudit.yml to a branch that is not, such as night-audit-reports`;
    throw new RemoteError(`${error.message} (${advice})`, { cause: error });
  }
}

/** Makes one commit on top of `start`, in a worktree, so the user's checkout is not touched, and pushes it to `target`. */
async function commitAndPush(git: Git, start: RemoteBranch, target: RemoteBranch, files: readonly ReportFile[], message: string): Promise<CommittedReport> {
  const base = await resolveCommit(git, start.ref);
  return withWorktree(git, { branch: WORKTREE_BRANCH, base }, async (worktree) => {
    for (const { path, content } of files) writeReportFile(worktree.dir, path, content);
    // Forced, because the repository can ignore the directory.
    await worktree.run(["add", "--force", "--", ...files.map(({ path }) => path)]);
    // The repository's hooks and a signing key could both wait for input.
    // Empty when a new branch starts from a `main` that has the same files already.
    const options = ["--quiet", "--no-gpg-sign", "--allow-empty", "--message", message];
    await worktree.run(["-c", "core.hooksPath=/dev/null", "commit", ...options]);
    const commit = await resolveCommit(worktree, "HEAD");
    await pushReport(worktree, commit, target);
    return { commit };
  });
}

/**
 * Commits all files together. Both operations fetch first, so that a retry sees what was pushed
 * meanwhile. Only the first file, which must be text, decides whether that has happened: the others
 * can differ in bytes between machines. The first commit creates a missing `branch` from `mainBranch`.
 */
export function reportCommitter(git: Git, { branch, mainBranch }: ReportTarget, files: readonly ReportFile[], message: string) {
  const { path, content } = files[0] ?? {};
  if (path === undefined || typeof content !== "string") throw new Error("a report commit needs a text file as its first file");
  const target = remoteBranch("origin", branch);
  /** Fetches the branch that the next commit goes on top of: the target, or `mainBranch` when the remote has no target yet. */
  const fetchStart = async (): Promise<RemoteBranch> => {
    const exists = branch === mainBranch || (await remoteHead(git, target.remote, branch)) !== undefined;
    const start = exists ? target : remoteBranch(target.remote, mainBranch);
    await fetchBranch(git, start);
    return start;
  };
  const findOn = async (start: RemoteBranch): Promise<CommittedReport | undefined> =>
    start === target ? findCommitted(git, target, path, content) : undefined;
  return {
    find: async (): Promise<CommittedReport | undefined> => findOn(await fetchStart()),
    commit: async (): Promise<CommittedReport> => {
      const start = await fetchStart();
      return (await findOn(start)) ?? (await commitAndPush(git, start, target, files, message));
    },
  };
}
