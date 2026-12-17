import { accessSync, constants } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

/** Where package managers on Linux and macOS install programs. */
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

export function findCrontab(dirs: readonly string[] = SYSTEM_DIRS): string {
  return findProgram("crontab", dirs);
}

export function findPython(dirs: readonly string[] = SYSTEM_DIRS): string {
  return findProgram("python3", dirs);
}

/** Next to the running Node first, then where pnpm and `npm --prefix ~/.local` install. */
function nodeToolDirs(): string[] {
  const userDirs = [".local/bin", ".local/share/pnpm", "Library/pnpm"].map((dir) => join(homedir(), dir));
  return [dirname(process.execPath), ...SYSTEM_DIRS, ...userDirs];
}

export function findTirion(dirs: readonly string[] = nodeToolDirs()): string {
  return findProgram("tirion", dirs);
}

export function findClaude(dirs: readonly string[] = nodeToolDirs()): string {
  return findProgram("claude", dirs);
}

/**
 * The command that starts a Node package manager: the program itself, or Corepack, which
 * downloads it.
 */
export function findPackageManager(
  name: "npm" | "pnpm" | "yarn",
  dirs: readonly string[] = nodeToolDirs(),
): [file: string, ...args: string[]] {
  try {
    return [findProgram(name, dirs)];
  } catch (error) {
    if (!dirs.some((dir) => isExecutable(join(dir, "corepack")))) throw error;
    return [findProgram("corepack", dirs), name];
  }
}
