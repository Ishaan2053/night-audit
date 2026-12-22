import { describe, expect, it } from "vitest";
import { isNodeTestPath } from "../../src/adapters/node-paths.ts";
import type { Baseline, Mutant, TestRef } from "../../src/adapters/types.ts";
import { MERGE_POLICIES } from "../../src/config/schema.ts";
import { touchedPaths } from "../../src/git/diff.ts";
import {
  accountKills,
  checkBudget,
  classifyNewTestFailure,
  commitBudget,
  decideMerge,
  nextStepForSurvivor,
  NOTHING_USED,
  recordAttempt,
  spend,
  TIRION_RUNS_PER_COMMIT,
} from "../../src/pipeline/guardrails.ts";

const adapter = { isTestPath: isNodeTestPath };
const TESTS = ["test/price.test.ts", "src/cart.spec.ts"];
const SOURCE = ["src/price.ts"];
const MIXED = [...TESTS, ...SOURCE];

function mutant(overrides: Partial<Mutant> = {}): Mutant {
  return {
    file: "src/price.ts",
    line: 3,
    mutator: "Regex",
    status: "survived",
    replacement: "/a/",
    killedBy: [],
    ...overrides,
  };
}

describe("decideMerge", () => {
  it.each([
    ["tests-only", "tests", TESTS, "merge"],
    ["tests-only", "source", SOURCE, "leave-pr"],
    ["tests-only", "mixed", MIXED, "leave-pr"],
    ["none", "tests", TESTS, "leave-pr"],
    ["none", "source", SOURCE, "leave-pr"],
    ["none", "mixed", MIXED, "leave-pr"],
    ["all", "tests", TESTS, "merge"],
    ["all", "source", SOURCE, "merge"],
    ["all", "mixed", MIXED, "merge"],
  ] as const)("%s with a %s diff that passed", (policy, _kind, paths, action) => {
    expect(decideMerge(policy, paths, adapter, true, true).action).toBe(action);
  });

  describe.each(MERGE_POLICIES)("under %s", (policy) => {
    it.each([
      [false, false, "CI is not green"],
      [false, true, "CI is not green"],
      [true, false, "the SonarQube quality gate did not pass"],
    ])("parks when CI is %s and the gate is %s", (ciGreen, gatePassed, reason) => {
      for (const paths of [TESTS, SOURCE, MIXED]) {
        expect(decideMerge(policy, paths, adapter, ciGreen, gatePassed)).toEqual({ action: "park", reason });
      }
    });

    it("parks an empty diff", () => {
      expect(decideMerge(policy, [], adapter, true, true)).toEqual({ action: "park", reason: "the diff is empty" });
    });
  });

  it.each(["package.json", ".github/workflows/ci.yml", "vitest.config.ts", "src/test/helper.ts", "test/../src/a.ts"])(
    "does not merge %s under tests-only",
    (path) => {
      const decision = decideMerge("tests-only", [...TESTS, path], adapter, true, true);
      expect(decision.action).toBe("leave-pr");
      expect(decision.reason).toContain(`other paths: ${JSON.stringify(path)}`);
    },
  );

  it("does not merge a source file that was renamed to a test", () => {
    const paths = touchedPaths([
      { path: "test/price.ts", previousPath: "src/price.ts", status: "renamed", ranges: [] },
    ]);
    expect(decideMerge("tests-only", paths, adapter, true, true).action).toBe("leave-pr");
  });

  it("shortens a long list of paths", () => {
    const paths = Array.from({ length: 7 }, (_, index) => `src/${String(index)}.ts`);
    const { reason } = decideMerge("tests-only", paths, adapter, true, true);
    expect(reason).toContain('"src/4.ts" and 2 more');
    expect(reason).not.toContain("src/5.ts");
  });
});

describe("classifyNewTestFailure", () => {
  const failed: TestRef = { file: "test/price.test.ts", name: "rounds up" };
  const other: TestRef = { file: "test/cart.test.ts", name: "rounds up" };
  const clean: Baseline = { flaky: [], failing: [] };

  it.each([
    ["a new test on unmodified source", failed, clean, TESTS, "suspected-bug"],
    ["a test file that does not load", { ...failed, name: "" }, clean, TESTS, "suspected-bug"],
    ["a test with the name of a known one in another file", failed, { flaky: [other], failing: [other] }, TESTS, "suspected-bug"],
    ["an old test in a file that the diff did not touch", other, clean, TESTS, "untouched"],
    ["an old test in an untouched file next to a source change", other, clean, MIXED, "source-changed"],
    ["a new test next to a source change", failed, clean, MIXED, "source-changed"],
    ["an unstable test", failed, { flaky: [failed], failing: [] }, TESTS, "flaky"],
    ["an unstable test next to a source change", failed, { flaky: [failed], failing: [] }, MIXED, "flaky"],
    ["a test that always failed", failed, { flaky: [], failing: [failed] }, TESTS, "known-failure"],
    ["a test that always failed, next to a source change", failed, { flaky: [], failing: [failed] }, MIXED, "known-failure"],
  ] as const)("%s", (_title, test, baseline, paths, kind) => {
    const { flaky, failing } = baseline;
    expect(classifyNewTestFailure(test, { flaky: [...flaky], failing: [...failing] }, paths, adapter)).toBe(kind);
  });
});

describe("budget", () => {
  const limits = { minutes: 25, mutants: 80, tirionRuns: 10 };

  it("takes the limits from the configuration", () => {
    expect(
      commitBudget({ minutesPerCommit: 5, mutantsPerCommit: 6, maxAttemptsPerMutant: 2, mutationWorkers: 3, planWaitHours: 6, ciWaitMinutes: 30 }),
    ).toEqual({ minutes: 5, mutants: 6, tirionRuns: TIRION_RUNS_PER_COMMIT });
  });

  it("adds up without changing the earlier total", () => {
    const first = spend(NOTHING_USED, { minutes: 1.5, tirionRuns: 2 });
    const second = spend(first, { minutes: 1, mutants: 17 });
    expect(first).toEqual({ minutes: 1.5, mutants: 0, tirionRuns: 2 });
    expect(second).toEqual({ minutes: 2.5, mutants: 17, tirionRuns: 2 });
    expect(NOTHING_USED).toEqual({ minutes: 0, mutants: 0, tirionRuns: 0 });
  });

  it.each([-1, Number.NaN, Number.POSITIVE_INFINITY])("does not accept %s", (minutes) => {
    expect(() => spend(NOTHING_USED, { minutes })).toThrow(RangeError);
  });

  it("has everything left at the start", () => {
    expect(checkBudget(limits, NOTHING_USED)).toEqual({ remaining: limits, exhausted: [] });
  });

  it.each(["minutes", "mutants", "tirionRuns"] as const)("tracks %s by itself", (item) => {
    const limit = limits[item];
    const almost = checkBudget(limits, spend(NOTHING_USED, { [item]: limit - 1 }));
    expect(almost).toEqual({ remaining: { ...limits, [item]: 1 }, exhausted: [] });
    for (const amount of [limit, limit + 1]) {
      const status = checkBudget(limits, spend(NOTHING_USED, { [item]: amount }));
      expect(status).toEqual({ remaining: { ...limits, [item]: 0 }, exhausted: [item] });
    }
  });

  it("names everything that ran out", () => {
    expect(checkBudget(limits, limits).exhausted).toEqual(["minutes", "mutants", "tirionRuns"]);
  });
});

describe("attempts per mutant", () => {
  it("skips a mutant after the last attempt", () => {
    const none = {};
    const once = recordAttempt(none, [mutant()]);
    const twice = recordAttempt(once, [mutant()]);
    expect([none, once, twice].map((attempts) => nextStepForSurvivor(mutant(), attempts, 2))).toEqual([
      "attempt",
      "attempt",
      "unkilled-skipped",
    ]);
  });

  it.each([{ file: "src/b.ts" }, { line: 4 }, { mutator: "Other" }, { replacement: "/b/" }])(
    "counts a mutant with another %o separately",
    (difference) => {
      const attempts = recordAttempt({}, [mutant()]);
      expect(nextStepForSurvivor(mutant(difference), attempts, 1)).toBe("attempt");
      expect(nextStepForSurvivor(mutant({ status: "no-coverage" }), attempts, 1)).toBe("unkilled-skipped");
    },
  );

  it("counts one attempt for equal mutants in the same job", () => {
    const attempts = recordAttempt({}, [mutant(), mutant()]);
    expect(nextStepForSurvivor(mutant(), attempts, 2)).toBe("attempt");
  });

  it("keeps the counts through JSON", () => {
    const attempts = recordAttempt({}, [mutant()]);
    expect(JSON.parse(JSON.stringify(attempts))).toEqual(attempts);
  });
});

describe("accountKills", () => {
  const stable: TestRef = { file: "test/a.test.ts", name: "stable" };
  const unstable: TestRef = { file: "test/a.test.ts", name: "unstable" };
  const empty = { killed: [], survived: [], flakyKills: [], errors: [], unattributed: [] };

  it.each([
    ["killed", "killed"],
    ["timeout", "killed"],
    ["survived", "survived"],
    ["no-coverage", "survived"],
    ["error", "errors"],
  ] as const)("counts %s as %s", (status, list) => {
    const tested = mutant({ status });
    expect(accountKills([tested], [])).toEqual({ ...empty, [list]: [tested] });
  });

  it.each([
    ["a stable test", [stable], "killed"],
    ["an unstable test", [unstable], "flakyKills"],
    ["a stable and an unstable test", [unstable, stable], "killed"],
    ["a test with the same name in another file", [{ ...unstable, file: "test/b.test.ts" }], "killed"],
    ["the file of an unstable test", [{ file: "test/a.test.ts", name: "" }], "flakyKills"],
    ["another file", [{ file: "test/b.test.ts", name: "" }], "killed"],
    ["its file and a stable file", [{ file: "test/a.test.ts", name: "" }, { file: "test/b.test.ts", name: "" }], "killed"],
  ] as const)("handles a kill by %s", (_title, killedBy, list) => {
    const killed = mutant({ status: "killed", killedBy: [...killedBy] });
    expect(accountKills([killed], [unstable])).toEqual({ ...empty, [list]: [killed] });
  });

  it("marks kills without a named test when there are unstable tests", () => {
    const killed = mutant({ status: "killed" });
    expect(accountKills([killed], [unstable])).toEqual({ ...empty, killed: [killed], unattributed: [killed] });
  });

  it("has nothing to count without mutants", () => {
    expect(accountKills([], [unstable])).toEqual(empty);
  });
});
