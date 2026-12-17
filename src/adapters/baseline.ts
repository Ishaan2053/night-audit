import type { Baseline, TestRef, TestRun } from "./types.ts";

/** Equal for two references to the same test. */
export function testKey({ file, name }: TestRef): string {
  return JSON.stringify([file, name]);
}

/** Compares runs of the same suite on the same code. */
export function compareRuns(runs: readonly TestRun[]): Baseline {
  const seen = new Map<string, { test: TestRef; outcomes: Set<string>; runs: Set<number> }>();
  runs.forEach((run, index) => {
    for (const { file, name, status } of run.tests) {
      const key = testKey({ file, name });
      const entry = seen.get(key) ?? { test: { file, name }, outcomes: new Set(), runs: new Set() };
      entry.outcomes.add(status);
      entry.runs.add(index);
      seen.set(key, entry);
    }
  });
  const tests = [...seen.values()];
  // Two tests can share a name, so one that always fails next to one that passes looks flaky.
  const isFlaky = (entry: (typeof tests)[number]): boolean =>
    entry.outcomes.size > 1 || entry.runs.size < runs.length;
  return {
    flaky: tests.filter(isFlaky).map(({ test }) => test),
    failing: tests.filter((entry) => !isFlaky(entry) && entry.outcomes.has("failed")).map(({ test }) => test),
  };
}
