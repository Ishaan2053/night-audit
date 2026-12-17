import { expect, it } from "vitest";
import { compareRuns } from "../../src/adapters/baseline.ts";
import type { TestCase, TestRun } from "../../src/adapters/types.ts";

function run(outcomes: Record<string, TestCase["status"]>): TestRun {
  return { passed: true, tests: Object.entries(outcomes).map(([name, status]) => ({ file: "a.test.ts", name, status })) };
}

it("separates unstable tests from failing ones", () => {
  const first = run({ stable: "passed", broken: "failed", unstable: "passed", missing: "passed", skipped: "skipped" });
  const second = run({ stable: "passed", broken: "failed", unstable: "failed", skipped: "skipped" });
  expect(compareRuns([first, second])).toEqual({
    flaky: [
      { file: "a.test.ts", name: "unstable" },
      { file: "a.test.ts", name: "missing" },
    ],
    failing: [{ file: "a.test.ts", name: "broken" }],
  });
});
