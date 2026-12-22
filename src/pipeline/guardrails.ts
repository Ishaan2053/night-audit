import { testKey } from "../adapters/baseline.ts";
import type { Baseline, Mutant, TestRef } from "../adapters/types.ts";
import type { MergePolicy, NightAuditConfig } from "../config/schema.ts";
import { isTestOnlyDiff, type TestPaths } from "../git/diff.ts";

const MAX_LISTED_PATHS = 5;

export interface MergeDecision {
  /** `leave-pr` is a good pull request that a person has to merge. `park` is one with a problem. */
  action: "merge" | "leave-pr" | "park";
  reason: string;
}

function listPaths(paths: readonly string[]): string {
  const listed = paths.slice(0, MAX_LISTED_PATHS).map((path) => JSON.stringify(path));
  const more = paths.length - listed.length;
  return listed.join(", ") + (more > 0 ? ` and ${String(more)} more` : "");
}

/**
 * What to do with a pull request. `diffPaths` must come from `touchedPaths`, so that a source
 * file renamed to a test file counts as a change to the source.
 *
 * The review of the second agent is not an input on purpose: it only advises, and never blocks or
 * allows a merge.
 */
export function decideMerge(
  policy: MergePolicy,
  diffPaths: readonly string[],
  adapter: TestPaths,
  ciGreen: boolean,
  gatePassed: boolean,
): MergeDecision {
  if (diffPaths.length === 0) return { action: "park", reason: "the diff is empty" };
  if (!ciGreen) return { action: "park", reason: "CI is not green" };
  if (!gatePassed) return { action: "park", reason: "the SonarQube quality gate did not pass" };
  switch (policy) {
    case "none":
      return { action: "leave-pr", reason: "the merge policy is none" };
    case "all":
      return { action: "merge", reason: "CI and the quality gate passed, and the merge policy is all" };
    case "tests-only": {
      if (isTestOnlyDiff(diffPaths, adapter)) {
        return { action: "merge", reason: "CI and the quality gate passed, and only tests changed" };
      }
      const others = diffPaths.filter((path) => !adapter.isTestPath(path));
      return {
        action: "leave-pr",
        reason: `the merge policy is tests-only and the diff has other paths: ${listPaths(others)}`,
      };
    }
  }
}

/**
 * - `suspected-bug`: keep the test as it is, in a parked pull request. Never edit it to pass.
 * - `untouched`: only tests changed, and not in the file of this test, so it says nothing about them.
 * - `source-changed`: the diff has more than tests, so the change itself can be the cause.
 * - `flaky` and `known-failure`: the test was unstable, or failed, before the diff.
 */
export type NewTestFailure = "suspected-bug" | "untouched" | "source-changed" | "flaky" | "known-failure";

function includesTest(tests: readonly TestRef[], test: TestRef): boolean {
  return tests.some((other) => testKey(other) === testKey(test));
}

/**
 * Why a test fails after Tirion wrote tests. `baseline` is from before the diff. An old test in a file
 * that the diff changed is treated like a new one. So is such a file that does not load. The caller
 * makes sure that the failure repeats: one failure alone is no suspected bug.
 */
export function classifyNewTestFailure(
  failed: TestRef,
  baseline: Baseline,
  diffPaths: readonly string[],
  adapter: TestPaths,
): NewTestFailure {
  if (includesTest(baseline.flaky, failed)) return "flaky";
  if (includesTest(baseline.failing, failed)) return "known-failure";
  if (!diffPaths.every((path) => adapter.isTestPath(path))) return "source-changed";
  return diffPaths.includes(failed.file) ? "suspected-bug" : "untouched";
}

/** What one commit may use, or has used. Plain data, so that it survives a restart. */
export interface CommitBudget {
  minutes: number;
  mutants: number;
  /** Starts of Tirion: the sum of `attempts` in the results of `runTirion`, without those that the provider refused. */
  tirionRuns: number;
}

export type BudgetItem = keyof CommitBudget;

const BUDGET_ITEMS: readonly BudgetItem[] = ["minutes", "mutants", "tirionRuns"];

/** There is no setting for this. It is room for two jobs in which every retry is needed. */
export const TIRION_RUNS_PER_COMMIT = 10;

export const NOTHING_USED: Readonly<CommitBudget> = { minutes: 0, mutants: 0, tirionRuns: 0 };

export function commitBudget(budgets: NightAuditConfig["budgets"]): CommitBudget {
  return {
    minutes: budgets.minutesPerCommit,
    mutants: budgets.mutantsPerCommit,
    tirionRuns: TIRION_RUNS_PER_COMMIT,
  };
}

function mapBudget(valueOf: (item: BudgetItem) => number): CommitBudget {
  return { minutes: valueOf("minutes"), mutants: valueOf("mutants"), tirionRuns: valueOf("tirionRuns") };
}

/** Returns the new total. */
export function spend(used: Readonly<CommitBudget>, amount: Partial<CommitBudget>): CommitBudget {
  return mapBudget((item) => {
    const added = amount[item] ?? 0;
    // NaN would make every later comparison with the limit false.
    if (!Number.isFinite(added) || added < 0) throw new RangeError(`Cannot spend ${String(added)} ${item}`);
    return used[item] + added;
  });
}

export interface BudgetStatus {
  /** Never below 0. */
  remaining: CommitBudget;
  /** Items of which nothing is left. */
  exhausted: BudgetItem[];
}

export function checkBudget(limits: Readonly<CommitBudget>, used: Readonly<CommitBudget>): BudgetStatus {
  const remaining = mapBudget((item) => Math.max(0, limits[item] - used[item]));
  return { remaining, exhausted: BUDGET_ITEMS.filter((item) => remaining[item] === 0) };
}

/** Number of Tirion attempts per mutant. Plain data, so that it survives a restart. */
export type MutantAttempts = Readonly<Record<string, number>>;

/** Two equal mutations on one line share a key, since reports do not tell the column. */
export function mutantKey({ file, line, mutator, replacement }: Mutant): string {
  return JSON.stringify([file, line, mutator, replacement]);
}

/** Counts one attempt for each mutant that was in the job. Returns the new counts. */
export function recordAttempt(attempts: MutantAttempts, mutants: readonly Mutant[]): MutantAttempts {
  const counts: Record<string, number> = { ...attempts };
  for (const key of new Set(mutants.map(mutantKey))) counts[key] = (counts[key] ?? 0) + 1;
  return counts;
}

/** `unkilled-skipped` means that Tirion tried often enough. The mutant is likely equivalent. */
export function nextStepForSurvivor(
  mutant: Mutant,
  attempts: MutantAttempts,
  maxAttemptsPerMutant: number,
): "attempt" | "unkilled-skipped" {
  return (attempts[mutantKey(mutant)] ?? 0) < maxAttemptsPerMutant ? "attempt" : "unkilled-skipped";
}

/** Every mutant is in exactly one of the lists, except for `unattributed`. */
export interface KillAccount {
  /** Detected by a test, or by running into the time limit. */
  killed: Mutant[];
  /** Not detected, or not run by any test. */
  survived: Mutant[];
  /** Only unstable tests failed, so nothing is known: neither killed nor survived. */
  flakyKills: Mutant[];
  /** The tool could not test these. */
  errors: Mutant[];
  /**
   * The part of `killed` that an unstable test may have caused: there are unstable tests and the
   * report names no test. That is so for every mutant killed in Python.
   */
  unattributed: Mutant[];
}

/** Sorts tested mutants, without trusting the tests that `baselineFlaky` found to be unstable. */
export function accountKills(mutants: readonly Mutant[], flaky: readonly TestRef[]): KillAccount {
  const account: KillAccount = { killed: [], survived: [], flakyKills: [], errors: [], unattributed: [] };
  const unstable = new Set(flaky.map(testKey));
  const unstableFiles = new Set(flaky.map(({ file }) => file));
  // A kill known only by its file, as with Node's test runner, may come from any test in it.
  const isUnstable = (test: TestRef): boolean =>
    unstable.has(testKey(test)) || (test.name === "" && unstableFiles.has(test.file));
  const isFlakyKill = ({ killedBy }: Mutant): boolean => killedBy.length > 0 && killedBy.every(isUnstable);
  for (const mutant of mutants) {
    switch (mutant.status) {
      case "killed":
        (isFlakyKill(mutant) ? account.flakyKills : account.killed).push(mutant);
        if (unstable.size > 0 && mutant.killedBy.length === 0) account.unattributed.push(mutant);
        break;
      case "timeout":
        account.killed.push(mutant);
        break;
      case "survived":
      case "no-coverage":
        account.survived.push(mutant);
        break;
      case "error":
        account.errors.push(mutant);
        break;
    }
  }
  return account;
}
