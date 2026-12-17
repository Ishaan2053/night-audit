import { CommandError, type Git } from "./command.ts";

export type PickResult = { state: "applied"; commit: string } | { state: "skipped"; reason: string };

async function isMerge(git: Git, sha: string): Promise<boolean> {
  const stdout = await git.run(["rev-list", "--parents", "--max-count=1", "--end-of-options", sha, "--"]);
  return stdout.trim().split(" ").length > 2;
}

/** The line that `cherry-pick -x` adds to the commit message. */
function originLine(sha: string): string {
  return `(cherry picked from commit ${sha})`;
}

/**
 * Applies a commit on top of a worktree's branch, keeping its author and message. A merge is
 * applied as the change it made to its first parent. A commit that conflicts or changes nothing
 * is skipped and leaves the worktree as git stopped: throw the worktree away. Any other failure
 * is an error.
 */
export async function cherryPick(worktree: Git, sha: string): Promise<PickResult> {
  const mainline = (await isMerge(worktree, sha)) ? ["--mainline=1"] : [];
  try {
    // The repository's hooks and a signing key could both wait for input.
    const options = ["-x", "--no-gpg-sign", "--allow-empty-message", ...mainline];
    await worktree.run(["-c", "core.hooksPath=/dev/null", "cherry-pick", ...options, "--end-of-options", sha]);
  } catch (error) {
    if (!(error instanceof CommandError)) throw error;
    const unmerged = await worktree.run(["diff", "--name-only", "--diff-filter=U", "-z"]);
    const paths = unmerged.split("\0").filter((path) => path !== "");
    if (paths.length > 0) return { state: "skipped", reason: `does not apply cleanly: ${paths.join(", ")}` };
    if (error.stderr.includes("cherry-pick is now empty")) {
      return { state: "skipped", reason: "changes nothing on this branch" };
    }
    throw error;
  }
  return { state: "applied", commit: (await worktree.run(["rev-parse", "HEAD"])).trim() };
}

/** The commit on `branch` that `cherryPick` made from `sha`. */
export async function findCherryPick(git: Git, sha: string, branch: string): Promise<string | undefined> {
  const search = ["--fixed-strings", `--grep=${originLine(sha)}`, "--max-count=1", "--format=%H"];
  const stdout = await git.run(["log", ...search, "--end-of-options", branch, "--"]);
  return stdout.trim() || undefined;
}
