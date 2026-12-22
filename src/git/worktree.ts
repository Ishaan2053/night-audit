import { realpathSync } from "node:fs";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { ownedTempName } from "../temp-name.ts";
import { CommandError, openGit, type Git } from "./command.ts";

/** Relative to the audited repository. */
export const WORKTREE_DIR = ".nightaudit/worktrees";

export interface WorktreeSpec {
  /** `nightaudit/<name>`. An existing branch of that name starts over from `base`. */
  branch: string;
  /** Commit to start from. */
  base: string;
  /**
   * Counted from 1. Each attempt gets its own directory, because a program that an interrupted
   * attempt started can still be writing to the earlier one.
   */
  attempt?: number;
}

/** The repository's own hooks could install packages or wait for input. */
const NO_HOOKS = ["-c", "core.hooksPath=/dev/null"];

/** Deletes a worktree in any state, including one that a kill left half created. */
async function removeWorktree(git: Git, path: string): Promise<void> {
  await rm(path, { recursive: true, force: true, maxRetries: 3 });
  try {
    // Forced twice: git locks a worktree while it is being created.
    await git.run(["worktree", "remove", "--force", "--force", path]);
  } catch (error) {
    if (!(error instanceof CommandError && error.stderr.includes("is not a working tree"))) throw error;
  }
}

/**
 * Runs `work` in a new worktree on a fix branch and removes the worktree afterwards. The
 * branch stays. What an interrupted run left behind is discarded first.
 */
export async function withWorktree<T>(
  git: Git,
  { branch, base, attempt = 1 }: WorktreeSpec,
  work: (worktree: Git) => T | Promise<T>,
): Promise<T> {
  // Only our own branches: the branch is reset, and its name becomes a directory.
  const name = /^nightaudit\/([\w-]+)$/.exec(branch)?.[1];
  if (name === undefined) throw new Error(`Invalid fix branch "${branch}": expected nightaudit/<name>`);
  const pathOf = (number: number): string =>
    join(realpathSync(git.dir), WORKTREE_DIR, number === 1 ? name : `${name}.${String(number)}`);
  const path = pathOf(attempt);

  // git does not check out a branch that another worktree still has.
  for (let number = 1; number <= attempt; number += 1) await removeWorktree(git, pathOf(number));
  await mkdir(dirname(path), { recursive: true });
  try {
    await git.run([...NO_HOOKS, "worktree", "add", "--quiet", "-B", branch, "--end-of-options", path, base]);
    return await work(openGit(path));
  } finally {
    await removeWorktree(git, path);
  }
}

/** Runs `work` in a temporary worktree without a branch. Nothing of it stays in the repository. */
export async function withDetachedWorktree<T>(git: Git, base: string, work: (worktree: Git) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(join(realpathSync(tmpdir()), ownedTempName("worktree")));
  const path = join(dir, "tree");
  try {
    await git.run([...NO_HOOKS, "worktree", "add", "--quiet", "--detach", "--end-of-options", path, base]);
    return await work(openGit(path));
  } finally {
    try {
      await removeWorktree(git, path);
    } finally {
      await rm(dir, { recursive: true, force: true, maxRetries: 3 });
    }
  }
}
