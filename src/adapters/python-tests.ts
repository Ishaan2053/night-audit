import { dirname, join } from "node:path";
import { CommandError, runCommand } from "../git/command.ts";
import { asRecord, asText, readReport } from "./json.ts";
import { helperPath, venvPython } from "./python-env.ts";
import type { TestCase, TestRun } from "./types.ts";

const TEST_TIMEOUT_MS = 10 * 60_000;
const PLUGIN = "nightaudit_pytest_report";

function parseTest(value: unknown): TestCase {
  const test = asRecord(value);
  const ref = { file: asText(test["file"]), name: asText(test["name"]) };
  const { status } = test;
  if (status === "failed") return { ...ref, status, failure: asText(test["failure"]) };
  if (status === "passed" || status === "skipped") return { ...ref, status };
  throw new Error(`Unknown test status in the pytest report: ${JSON.stringify(status)}`);
}

/** Reads the report of our pytest plugin. */
export function parsePytestReport(report: unknown): TestCase[] {
  if (!Array.isArray(report)) throw new Error("The pytest report is not a list");
  return report.map(parseTest);
}

/** Runs the whole suite. `workDir` is an empty directory for the report. */
export async function runPytest(repo: string, workDir: string, env: NodeJS.ProcessEnv): Promise<TestRun> {
  const report = join(workDir, "tests.json");
  const plugin = helperPath(`${PLUGIN}.py`);
  let failure: CommandError | undefined;
  try {
    await runCommand(venvPython(repo), ["-m", "pytest", "--rootdir=.", "-q", "--no-cov", "-p", PLUGIN], {
      label: "pytest",
      timeoutMs: TEST_TIMEOUT_MS,
      cwd: repo,
      env: { ...env, PYTHONPATH: dirname(plugin), NIGHTAUDIT_PYTEST_REPORT: report },
    });
  } catch (error) {
    if (!(error instanceof CommandError)) throw error;
    failure = error;
  }
  const contents = readReport(report);
  if (contents === undefined) throw failure ?? new Error("pytest did not write a report");
  return { passed: failure === undefined, tests: parsePytestReport(contents) };
}
