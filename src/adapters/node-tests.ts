import { existsSync, realpathSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { CommandError, runCommand } from "../git/command.ts";
import type { NodeProject } from "../init/detect.ts";
import { asArray, asRecord, asText, readReport } from "./json.ts";
import type { TestCase, TestRun } from "./types.ts";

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

/** Starts the runner's own script with Node: package managers leave it running on a timeout. */
function runnerArgs(repo: string, runner: NodeRunner, report: string): string[] {
  const dir = findPackage(repo, runner);
  if (dir === undefined) throw new Error(`${runner} is not installed in the repository`);
  return runner === "vitest"
    ? [join(dir, "vitest.mjs"), "run", "--reporter=json", `--outputFile=${report}`, "--coverage.enabled=false"]
    : [join(dir, "bin/jest.js"), "--ci", "--json", `--outputFile=${report}`, "--coverage=false"];
}

/** Runs the whole suite. `workDir` is an empty directory for the report. */
export async function runNodeTests(
  repo: string,
  runner: NodeRunner,
  workDir: string,
  env: NodeJS.ProcessEnv,
): Promise<TestRun> {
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
  // Both runners exit with an error when a test fails; the report tells that from a crash.
  const contents = readReport(report);
  if (contents === undefined) throw failure ?? new Error(`${runner} did not write a report`);
  return { passed: failure === undefined, tests: parseTestReport(contents, repo) };
}
