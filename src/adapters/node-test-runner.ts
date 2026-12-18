import { readdirSync, readFileSync, type Dirent } from "node:fs";
import { join, posix, relative, sep } from "node:path";
import { CommandError, runCommand } from "../git/command.ts";
import { asRecord, asText } from "./json.ts";
import { isNodeTestPath } from "./node-paths.ts";
import { helperPath } from "./python-env.ts";
import type { TestCase, TestRun } from "./types.ts";

const TEST_TIMEOUT_MS = 10 * 60_000;
export const NODE_REPORTER = "nightaudit_node_reporter.mjs";
/** Files that Node can run; a Markdown file under `test/` that names `node:test` is not one. */
const SCRIPT_FILE = /\.[cm]?[jt]s$/;
const DECLARATIONS = /\.d\.[cm]?ts$/;
const MARKER = "node:test";
const STATUSES: ReadonlySet<string> = new Set(["passed", "failed", "skipped"]);

export const NO_NODE_TESTS = "No test files for node --test found: test paths that import node:test";

function entriesOf(dir: string): Dirent[] {
  try {
    return readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
}

function mentionsNodeTest(path: string): boolean {
  try {
    return readFileSync(path, "utf8").includes(MARKER);
  } catch {
    return false;
  }
}

function isCandidate(path: string): boolean {
  return SCRIPT_FILE.test(path) && !DECLARATIONS.test(path) && isNodeTestPath(path);
}

function* walk(repo: string, dir: string): Generator<string> {
  for (const entry of entriesOf(join(repo, dir))) {
    if (entry.name.startsWith(".") || entry.name === "node_modules") continue;
    const path = dir === "" ? entry.name : posix.join(dir, entry.name);
    if (entry.isDirectory()) yield* walk(repo, path);
    else if (entry.isFile() && isCandidate(path) && mentionsNodeTest(join(repo, path))) yield path;
  }
}

/**
 * Test files of Node's test runner, relative to the repository and sorted: test paths that
 * import `node:test`, outside `node_modules` and directories that start with a dot.
 */
export function findNodeTestFiles(repo: string): string[] {
  return [...walk(repo, "")].sort((a, b) => a.localeCompare(b));
}

/** The test files, or an error that says there are none. */
export function requireNodeTestFiles(repo: string): string[] {
  const files = findNodeTestFiles(repo);
  if (files.length === 0) throw new Error(NO_NODE_TESTS);
  return files;
}

/** A path as a glob that matches only itself. Node and StrykerJS read test files as globs. */
export function globLiteral(path: string): string {
  return path.replace(/[*?[\]{}()]/g, "[$&]");
}

function testFileArg(path: string): string {
  const literal = globLiteral(path);
  // A leading `-` would be read as an option.
  return literal.startsWith("-") ? `./${literal}` : literal;
}

/** Arguments for Node that run the files with our reporter. */
export function nodeTestArgs(files: readonly string[], report: string): string[] {
  return [
    "--test",
    `--test-reporter=${helperPath(NODE_REPORTER)}`,
    `--test-reporter-destination=${report}`,
    ...files.map(testFileArg),
  ];
}

function parseLine(repo: string, line: string): TestCase {
  const entry = asRecord(JSON.parse(line));
  const status = asText(entry["status"]);
  if (!STATUSES.has(status)) throw new Error("The node --test report has a test without a status");
  const path = asText(entry["file"]);
  const file = path === "" ? "" : relative(repo, path).split(sep).join("/");
  const ref = { file, name: asText(entry["name"]) };
  if (status !== "failed") return { ...ref, status: status as "passed" | "skipped" };
  return { ...ref, status: "failed", failure: asText(entry["failure"]) };
}

/** Reads the report of our reporter: one JSON line per test. `repo` must be a real path. */
export function parseNodeReport(text: string, repo: string): TestCase[] {
  return text
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => parseLine(repo, line));
}

function readText(path: string): string | undefined {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return undefined;
  }
}

/** Runs every test file with `node --test`. `workDir` is an empty directory for the report. */
export async function runNodeTestRunner(repo: string, workDir: string, env: NodeJS.ProcessEnv): Promise<TestRun> {
  const files = requireNodeTestFiles(repo);
  const report = join(workDir, "tests.jsonl");
  let failure: CommandError | undefined;
  try {
    await runCommand(process.execPath, nodeTestArgs(files, report), {
      label: "node --test",
      timeoutMs: TEST_TIMEOUT_MS,
      cwd: repo,
      env,
    });
  } catch (error) {
    if (!(error instanceof CommandError)) throw error;
    failure = error;
  }
  const contents = readText(report);
  if (contents === undefined) throw failure ?? new Error("node --test did not write a report");
  return { passed: failure === undefined, tests: parseNodeReport(contents, repo) };
}
