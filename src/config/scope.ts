import { posix } from "node:path";

/** Whether a path in the repository matches one of the globs in `scope.include`. */
export function isInScope(include: readonly string[], path: string): boolean {
  return include.some((glob) => posix.matchesGlob(path, glob));
}
