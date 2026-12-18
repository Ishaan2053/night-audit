import { existsSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { CommandError, runCommand } from "../git/command.ts";
import type { NodeProject } from "../init/detect.ts";
import { asArray, asRecord, asText, readReport } from "./json.ts";
import { runNodeTestRunner } from "./node-test-runner.ts";
import type { TestCase, TestRef, TestRun } from "./types.ts";

const TEST_TIMEOUT_MS = 10 * 60_000;

export type NodeRunner = NodeProject["testRunner"];

/**
 * Directory of a package as seen from the repository, or undefined when it is not installed.
 * `require.resolve` would also search NODE_PATH, which pnpm points at our own packages.
 */
export function findPackage(repo: string, name: string): string | undefined {
  for (let dir = repo; ; dir = dirname(dir)) {
    const candidate = join(dir, "node_modules", name);
    if (existsSync(join(candidate, "package.json"))) return realpathSync(candidate);
    if (dir === dirname(dir)) return undefined;
  }
}

/** Vitest 5 puts " > " between the parts of a name where Jest and older versions have a space. */
export function normalizeTestName(name: string): string {
  return name.replaceAll(" > ", " ");
}

function parseTest(file: string, value: unknown): TestCase {
  const test = asRecord(value);
  const name = normalizeTestName([...asArray(test["ancestorTitles"]), test["title"]].map(asText).join(" "));
  if (test["status"] === "passed") return { file, name, status: "passed" };
  if (test["status"] !== "failed") return { file, name, status: "skipped" };
  return { file, name, status: "failed", failure: asArray(test["failureMessages"]).map(asText).join("\n") };
}

/** Reads the JSON report of Jest, which Vitest writes too. `repo` must be a real path. */
export function parseTestReport(report: unknown, repo: string): TestCase[] {
  const files = asRecord(report)["testResults"];
  if (!Array.isArray(files)) throw new Error("The test report has no testResults");
  return files.map(asRecord).flatMap((result) => {
    const file = relative(repo, asText(result["name"])).split(sep).join("/");
    const tests = asArray(result["assertionResults"]).map((test) => parseTest(file, test));
    if (result["status"] !== "failed" || tests.some(({ status }) => status === "failed")) return tests;
    return [...tests, { file, name: "", status: "failed" as const, failure: asText(result["message"]) }];
  });
}

function relativeFile(repo: string, file: unknown): string {
  const path = asText(file);
  return path === "" ? "" : relative(repo, path).split(sep).join("/");
}

function mochaRef(repo: string, test: Record<string, unknown>): TestRef {
  return { file: relativeFile(repo, test["file"]), name: normalizeTestName(asText(test["fullTitle"])) };
}

function mochaKey({ file, name }: TestRef): string {
  return JSON.stringify([file, name]);
}

function parseMochaTest(repo: string, value: unknown, pending: ReadonlySet<string>): TestCase {
  const test = asRecord(value);
  const ref = mochaRef(repo, test);
  if (pending.has(mochaKey(ref))) return { ...ref, status: "skipped" };
  const err = asRecord(test["err"]);
  if (Object.keys(err).length === 0) return { ...ref, status: "passed" };
  return { ...ref, status: "failed", failure: asText(err["stack"]) || asText(err["message"]) };
}

/**
 * Reads the report of Mocha's JSON reporter. `repo` must be a real path. A failed hook is only in
 * `failures` and becomes a failed test; when a test is listed twice, as after a retry, the last entry counts.
 */
export function parseMochaReport(report: unknown, repo: string): TestCase[] {
  const record = asRecord(report);
  const tests = record["tests"];
  if (!Array.isArray(tests)) throw new Error("The Mocha report has no tests");
  const none = new Set<string>();
  const pending = new Set(asArray(record["pending"]).map((entry) => mochaKey(mochaRef(repo, asRecord(entry)))));
  const results = new Map<string, TestCase>();
  for (const entry of tests) {
    const test = parseMochaTest(repo, entry, pending);
    results.set(mochaKey(test), test);
  }
  for (const entry of asArray(record["failures"])) {
    const failure = parseMochaTest(repo, entry, none);
    if (!results.has(mochaKey(failure))) results.set(mochaKey(failure), failure);
  }
  return [...results.values()];
}

/** The script that the package's `bin` entry of this name points at. */
function binOf(dir: string, name: string): string {
  const { bin } = asRecord(JSON.parse(readFileSync(join(dir, "package.json"), "utf8")));
  const path = typeof bin === "string" ? bin : asText(asRecord(bin)[name]);
  if (path === "") throw new Error(`${name} has no bin entry in its package.json`);
  return join(dir, path);
}

/** Starts the runner's own script with Node: package managers leave it running on a timeout. */
function runnerArgs(repo: string, runner: Exclude<NodeRunner, "node">, report: string): string[] {
  const dir = findPackage(repo, runner);
  if (dir === undefined) throw new Error(`${runner} is not installed in the repository`);
  switch (runner) {
    case "vitest":
      return [join(dir, "vitest.mjs"), "run", "--reporter=json", `--outputFile=${report}`, "--coverage.enabled=false"];
    case "jest":
      return [join(dir, "bin/jest.js"), "--ci", "--json", `--outputFile=${report}`, "--coverage=false"];
    case "mocha":
      return [binOf(dir, "mocha"), "--reporter", "json", "--reporter-option", `output=${report}`];
  }
}

/** Runs the whole suite. `workDir` is an empty directory for the report. Node runs its own runner. */
export async function runNodeTests(
  repo: string,
  runner: NodeRunner,
  workDir: string,
  env: NodeJS.ProcessEnv,
): Promise<TestRun> {
  if (runner === "node") return runNodeTestRunner(repo, workDir, env);
  const report = join(workDir, "tests.json");
  let failure: CommandError | undefined;
  try {
    await runCommand(process.execPath, runnerArgs(repo, runner, report), {
      label: runner,
      timeoutMs: TEST_TIMEOUT_MS,
      cwd: repo,
      env,
    });
  } catch (error) {
    if (!(error instanceof CommandError)) throw error;
    failure = error;
  }
  // The runners exit with an error when a test fails; the report tells that from a crash.
  // Mocha writes none when a file does not load.
  const contents = readReport(report);
  if (contents === undefined) throw failure ?? new Error(`${runner} did not write a report`);
  const tests = runner === "mocha" ? parseMochaReport(contents, repo) : parseTestReport(contents, repo);
  return { passed: failure === undefined, tests };
}
