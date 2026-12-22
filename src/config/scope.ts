import { posix } from "node:path";

/** The globs of `scope` in the configuration. Both are needed to tell what is in scope. */
export interface Scope {
  readonly include: readonly string[];
  /** Wins over `include`. */
  readonly exclude: readonly string[];
}

/** Whether a path in the repository matches a glob of `scope.include` and none of `scope.exclude`. */
export function isInScope({ include, exclude }: Scope, path: string): boolean {
  const matches = (glob: string): boolean => posix.matchesGlob(path, glob);
  return include.some(matches) && !exclude.some(matches);
}

/** The changed files that are in scope and not deleted. A commit without any has no code in scope. */
export function scopedFiles<T extends { path: string; status: string }>(scope: Scope, changed: readonly T[]): T[] {
  return changed.filter(({ path, status }) => status !== "deleted" && isInScope(scope, path));
}
