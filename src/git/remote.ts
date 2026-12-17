import { CommandError, type Git } from "./command.ts";

/** A fetch or push failed, so trying again later can help. */
export class RemoteError extends Error {
  override readonly name = "RemoteError";
}

export interface RemoteBranch {
  remote: string;
  branch: string;
  /** The remote-tracking ref. */
  ref: string;
}

export function remoteBranch(remote: string, branch: string): RemoteBranch {
  return { remote, branch, ref: `refs/remotes/${remote}/${branch}` };
}

/** Runs a git command that talks to a remote. */
export async function runRemote(git: Git, args: readonly string[]): Promise<string> {
  try {
    return await git.run(args);
  } catch (error) {
    if (error instanceof CommandError) throw new RemoteError(error.message, { cause: error });
    throw error;
  }
}

export async function fetchBranch(git: Git, { remote, branch, ref }: RemoteBranch): Promise<void> {
  const refspec = `+refs/heads/${branch}:${ref}`;
  await runRemote(git, ["fetch", "--quiet", "--no-tags", "--end-of-options", remote, refspec]);
}

/** Pushes a commit to a branch, never forced and without the repository's hooks. */
export async function pushCommit(git: Git, commit: string, remote: string, branch: string): Promise<void> {
  const target = `${commit}:refs/heads/${branch}`;
  await runRemote(git, ["-c", "core.hooksPath=/dev/null", "push", "--quiet", remote, target]);
}

/** The full SHA of a revision. */
export async function resolveCommit(git: Git, revision: string): Promise<string> {
  return (await git.run(["rev-parse", "--verify", "--end-of-options", `${revision}^{commit}`])).trim();
}
