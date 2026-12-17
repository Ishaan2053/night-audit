import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, posix } from "node:path";
import { CommandError, type Git } from "../git/command.ts";
import { fetchBranch, pushCommit, remoteBranch, resolveCommit, type RemoteBranch } from "../git/remote.ts";
import { withWorktree } from "../git/worktree.ts";
import { isNight } from "./night.ts";

const REPORT_BRANCH = "nightaudit/report";

/** Relative to the repository. `dir` is `report.markdownDir`. */
export function reportPath(dir: string, night: string, extension: "md" | "html"): string {
  return posix.join(dir, `${night}.${extension}`);
}

/** Whether the path is one that Night Audit commits its reports to. */
export function isReportPath(dir: string, path: string): boolean {
  const night = posix.basename(path, ".md");
  return isNight(night) && path === reportPath(dir, night, "md");
}

export function writeReportFile(repo: string, path: string, text: string): void {
  const file = join(repo, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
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

/** Commits one file on top of the remote branch, in a worktree, so the user's checkout is not touched. */
async function commitAndPush(git: Git, main: RemoteBranch, path: string, text: string): Promise<CommittedReport> {
  const base = await resolveCommit(git, main.ref);
  return withWorktree(git, { branch: REPORT_BRANCH, base }, async (worktree) => {
    writeReportFile(worktree.dir, path, text);
    // Forced, because the repository can ignore the directory.
    await worktree.run(["add", "--force", "--", path]);
    // The repository's hooks and a signing key could both wait for input.
    const options = ["--quiet", "--no-gpg-sign", "--message", `docs: Night Audit report ${posix.basename(path, ".md")}`];
    await worktree.run(["-c", "core.hooksPath=/dev/null", "commit", ...options]);
    const commit = await resolveCommit(worktree, "HEAD");
    await pushCommit(worktree, commit, main.remote, main.branch);
    return { commit };
  });
}

/** Where a report goes. Both operations fetch first, so that a retry sees what was pushed meanwhile. */
export function reportCommitter(git: Git, mainBranch: string, path: string, text: string) {
  const main = remoteBranch("origin", mainBranch);
  const find = (): Promise<CommittedReport | undefined> => findCommitted(git, main, path, text);
  return {
    find,
    commit: async (): Promise<CommittedReport> => (await find()) ?? (await commitAndPush(git, main, path, text)),
  };
}
