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

/** The only branches that a push may replace: those that Night Audit made. */
export const REPLACEABLE_PREFIX = "nightaudit/";

/** The option that replaces `branch` only while its head on the remote is still `lease`. */
export function forceWithLease(branch: string, lease: string): string {
  if (!branch.startsWith(REPLACEABLE_PREFIX)) {
    throw new Error(`refusing to force-push ${branch}: only branches under ${REPLACEABLE_PREFIX} may be replaced`);
  }
  return `--force-with-lease=refs/heads/${branch}:${lease}`;
}

/**
 * Pushes a commit to a branch without the repository's hooks. Never forced, unless `lease` is given: the
 * head the branch had when it was read. Then the commit replaces that head, and the push fails if the
 * branch moved since. Only a branch under `nightaudit/` may be replaced.
 */
export async function pushCommit(git: Git, commit: string, remote: string, branch: string, lease?: string): Promise<void> {
  const target = `${commit}:refs/heads/${branch}`;
  const force = lease === undefined ? [] : [forceWithLease(branch, lease)];
  await runRemote(git, ["-c", "core.hooksPath=/dev/null", "push", "--quiet", ...force, remote, target]);
}

/** The head of a branch on a remote, or undefined when the remote has no such branch. */
export async function remoteHead(git: Git, remote: string, branch: string): Promise<string | undefined> {
  const listed = await runRemote(git, ["ls-remote", remote, `refs/heads/${branch}`]);
  const [head = ""] = listed.trim().split(/\s/);
  return head === "" ? undefined : head;
}

/** The full SHA of a revision. */
export async function resolveCommit(git: Git, revision: string): Promise<string> {
  return (await git.run(["rev-parse", "--verify", "--end-of-options", `${revision}^{commit}`])).trim();
}
