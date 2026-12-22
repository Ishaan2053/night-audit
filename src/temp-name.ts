/** The prefix of every temp folder that Night Audit makes. */
export const TEMP_PREFIX = "nightaudit-";

/** `nightaudit-<pid>-XXXXXX` or `nightaudit-worktree-<pid>-XXXXXX`; `mkdtemp` adds the last part. */
const OWNED_NAME = /^nightaudit-(?:worktree-)?([1-9]\d*)-[^-]+$/;

/** The name, for `mkdtemp`, of a temp folder that a run works in. It carries the pid of this process. */
export function ownedTempName(kind?: "worktree"): string {
  return `${TEMP_PREFIX}${kind === undefined ? "" : `${kind}-`}${String(process.pid)}-`;
}

/** The pid of the process that made the temp folder `name`. Undefined for a folder that does not say. */
export function tempOwner(name: string): number | undefined {
  const pid = OWNED_NAME.exec(name)?.[1];
  return pid === undefined ? undefined : Number(pid);
}
