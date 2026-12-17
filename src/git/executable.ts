import { accessSync, constants } from "node:fs";
import { join } from "node:path";

/** Where package managers on Linux and macOS install git. */
const GIT_DIRS = ["/usr/bin", "/usr/local/bin", "/opt/homebrew/bin", "/run/current-system/sw/bin"];

function isExecutable(path: string): boolean {
  try {
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * Absolute path of git. PATH is not searched: it can contain directories that others can
 * write to, or the audited repository itself.
 */
export function findGit(dirs: readonly string[] = GIT_DIRS): string {
  const git = dirs.map((dir) => join(dir, "git")).find(isExecutable);
  if (git === undefined) throw new Error(`git not found in ${dirs.join(", ")}`);
  return git;
}
