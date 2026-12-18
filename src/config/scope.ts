import { posix } from "node:path";

/** Whether a path in the repository matches one of the globs in `scope.include`. */
export function isInScope(include: readonly string[], path: string): boolean {
  return include.some((glob) => posix.matchesGlob(path, glob));
}

/** The changed files that are in scope: not deleted, and matching `scope.include`. A commit without any has no code in scope. */
export function scopedFiles<T extends { path: string; status: string }>(include: readonly string[], changed: readonly T[]): T[] {
  return changed.filter(({ path, status }) => status !== "deleted" && isInScope(include, path));
}
