import type { NodeProject } from "../init/detect.ts";
import { NODE_EXEC } from "../init/templates.ts";

const PLAIN_WORD = /^[\w./@-]+$/;
const CONTROL = /\p{Cc}/u;

/**
 * A path from the repository as one word for a POSIX shell. Undefined for a path with a control
 * character, such as a newline, since no single line could be trusted to hold it.
 */
export function shellPath(path: string): string | undefined {
  if (path === "" || CONTROL.test(path)) return undefined;
  // A leading `-` would be read as an option.
  const safe = path.startsWith("-") ? `./${path}` : path;
  return PLAIN_WORD.test(safe) ? safe : `'${safe.replaceAll("'", String.raw`'\''`)}'`;
}

type CommandProject = Pick<NodeProject, "packageManager" | "hasLockfile" | "testRunner">;

function nodeInstall({ packageManager, hasLockfile }: CommandProject): string {
  if (packageManager !== "npm") return `${packageManager} install`;
  return hasLockfile ? "npm ci" : "npm install";
}

function nodeRunner(runner: NodeProject["testRunner"], file: string): string {
  switch (runner) {
    case "vitest":
      return `vitest run ${file}`;
    case "jest":
      return `jest --runTestsByPath ${file}`;
    case "mocha":
      return `mocha ${file}`;
    case "node":
      return `node --test ${file}`;
    default: {
      const unknown: never = runner;
      throw new Error(`Unknown test runner ${String(unknown)}`);
    }
  }
}

/**
 * Installs and runs one test file. No test name filter: Vitest 5 joins names with ` > ` where Night
 * Audit stores spaces, so `-t` would run nothing and look green.
 */
export function nodeTestCommand(project: CommandProject, file: string): string | undefined {
  const path = shellPath(file);
  if (path === undefined) return undefined;
  // Node is not a dependency of the repository, so it needs no exec prefix.
  const exec = project.testRunner === "node" ? "" : `${NODE_EXEC[project.packageManager]} `;
  return `${nodeInstall(project)} && ${exec}${nodeRunner(project.testRunner, path)}`;
}

/** Runs one test file in the Python environment that the person already has. */
export function pythonTestCommand(file: string): string | undefined {
  const path = shellPath(file);
  return path === undefined ? undefined : `python -m pytest ${path}`;
}
