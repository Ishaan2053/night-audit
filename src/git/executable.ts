import { accessSync, constants } from "node:fs";
import { join } from "node:path";

/** Where package managers on Linux and macOS install git and gh. */
const SYSTEM_DIRS = ["/usr/bin", "/usr/local/bin", "/opt/homebrew/bin", "/run/current-system/sw/bin"];

function isExecutable(path: string): boolean {
  try {
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * Absolute path of a program. PATH is not searched: it can contain directories that others
 * can write to, or the audited repository itself.
 */
function findProgram(name: string, dirs: readonly string[]): string {
  const program = dirs.map((dir) => join(dir, name)).find(isExecutable);
  if (program === undefined) throw new Error(`${name} not found in ${dirs.join(", ")}`);
  return program;
}

export function findGit(dirs: readonly string[] = SYSTEM_DIRS): string {
  return findProgram("git", dirs);
}

export function findGh(dirs: readonly string[] = SYSTEM_DIRS): string {
  return findProgram("gh", dirs);
}
