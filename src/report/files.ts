import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, posix } from "node:path";
import { CommandError, type Git } from "../git/command.ts";
import { fetchBranch, pushCommit, remoteBranch, resolveCommit, type RemoteBranch } from "../git/remote.ts";
import { withWorktree } from "../git/worktree.ts";
import { runLogPath } from "../heartbeat/heartbeat.ts";
import { isNight } from "./night.ts";

const REPORT_BRANCH = "nightaudit/report";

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

/** The commit on the remote branch that has this file with this text. */
async function findCommitted(git: Git, main: RemoteBranch, path: string, text: string): Promise<CommittedReport | undefined> {
  await fetchBranch(git, main);
  try {
    if ((await git.run(["show", "--end-of-options", `${main.ref}:${path}`])) !== text) return undefined;
  } catch (error) {
    // The file does not exist there.
    if (error instanceof CommandError) return undefined;
    throw error;
  }
  return { commit: (await git.run(["log", "--max-count=1", "--format=%H", "--end-of-options", main.ref, "--", path])).trim() };
}

/** Makes one commit on top of the remote branch, in a worktree, so the user's checkout is not touched. */
async function commitAndPush(git: Git, main: RemoteBranch, files: readonly ReportFile[], message: string): Promise<CommittedReport> {
  const base = await resolveCommit(git, main.ref);
  return withWorktree(git, { branch: REPORT_BRANCH, base }, async (worktree) => {
    for (const { path, content } of files) writeReportFile(worktree.dir, path, content);
    // Forced, because the repository can ignore the directory.
    await worktree.run(["add", "--force", "--", ...files.map(({ path }) => path)]);
    // The repository's hooks and a signing key could both wait for input.
    const options = ["--quiet", "--no-gpg-sign", "--message", message];
    await worktree.run(["-c", "core.hooksPath=/dev/null", "commit", ...options]);
    const commit = await resolveCommit(worktree, "HEAD");
    await pushCommit(worktree, commit, main.remote, main.branch);
    return { commit };
  });
}

/**
 * Commits all files together. Both operations fetch first, so that a retry sees what was pushed
 * meanwhile. Only the first file, which must be text, decides whether that has happened: the others
 * can differ in bytes between machines.
 */
export function reportCommitter(git: Git, mainBranch: string, files: readonly ReportFile[], message: string) {
  const { path, content } = files[0] ?? {};
  if (path === undefined || typeof content !== "string") throw new Error("a report commit needs a text file as its first file");
  const main = remoteBranch("origin", mainBranch);
  const find = (): Promise<CommittedReport | undefined> => findCommitted(git, main, path, content);
  return {
    find,
    commit: async (): Promise<CommittedReport> => (await find()) ?? (await commitAndPush(git, main, files, message)),
  };
}
