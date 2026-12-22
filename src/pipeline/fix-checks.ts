import { testKey } from "../adapters/baseline.ts";
import type { Baseline, Mutant, TestCase, TestRef } from "../adapters/types.ts";
import { isTestOnlyDiff } from "../git/diff.ts";
import { sourceFiles } from "./checkout.ts";
import type { FixJob } from "./fixer.ts";
import { accountKills, classifyNewTestFailure, mutantKey } from "./guardrails.ts";
import { describeTestProblems } from "./test-rules.ts";
import { resultOf, type Fix } from "./types.ts";

/** What the checks of new tests found. */
export type TestsCheck =
  | { state: "tested"; head: string; survivors: Mutant[] }
  | { state: "suspected-bug"; head: string; failures: TestCase[] }
  | { state: "stopped"; reason: string };

export type FixCheck = { ok: true } | { ok: false; reason: string };

export type ReadyFix = Extract<Fix, { state: "ready" }>;

/** Failures that the baseline does not explain, and the tests that are gone or skipped. */
interface SuiteCheck {
  /** Failed in both runs. */
  repeated: TestCase[];
  /** Failed in one of the two runs. */
  once: TestCase[];
  lost: string[];
}

/** Runs the suite, and once more when a test fails that was neither unstable nor failing in the baseline. */
async function checkSuite({ checkout, meter }: FixJob, baseline: Baseline): Promise<SuiteCheck> {
  const known = new Set([...baseline.flaky, ...baseline.failing].map(testKey));
  const run = async (): Promise<{ failed: TestCase[]; lost: string[] }> => {
    const { failed, lost } = await meter.time(() => checkout.test(baseline));
    return { failed: failed.filter((test) => !known.has(testKey(test))), lost };
  };
  const first = await run();
  if (first.failed.length === 0) return { repeated: [], once: [], lost: first.lost };
  const second = await run();
  const inFirst = new Set(first.failed.map(testKey));
  const inSecond = new Set(second.failed.map(testKey));
  return {
    repeated: first.failed.filter((test) => inSecond.has(testKey(test))),
    once: [
      ...first.failed.filter((test) => !inSecond.has(testKey(test))),
      ...second.failed.filter((test) => !inFirst.has(testKey(test))),
    ],
    // Also of the second run: a test that failed and is then gone did not pass.
    lost: [...new Set([...first.lost, ...second.lost])],
  };
}

function namesOf(tests: readonly TestRef[]): string[] {
  return tests.map(({ file, name }) => `${file}: ${name}`);
}

/**
 * Mutates the same lines again, with the new tests. A mutant that survived before and that now only
 * an `unstable` test killed is still a survivor: the new tests did not kill it.
 */
async function remainingSurvivors({ context, checkout, meter }: FixJob, unstable: readonly TestRef[]): Promise<Mutant[]> {
  const { files } = resultOf(context, "intake");
  const { survivors: before } = resultOf(context, "mutator");
  // The same limit as the first time gives the same mutants. They are not counted twice.
  const budget = { mutants: context.deps.config.budgets.mutantsPerCommit, timeoutMs: Math.max(1, meter.remainingMs) };
  const result = await meter.time(() => checkout.adapter.mutate(sourceFiles(files, checkout.adapter), budget));
  if (result.status === "unsupported") throw new Error(`the new tests could not be checked: ${result.reason}`);
  const { survived, flakyKills } = accountKills(result.mutants, unstable);
  const known = new Set(before.map(mutantKey));
  const notKilled = flakyKills.filter((mutant) => known.has(mutantKey(mutant)));
  return [...survived, ...notKilled.map((mutant): Mutant => ({ ...mutant, status: "survived", killedBy: [] }))];
}

/**
 * Whether mutants survive now that were killed before. As many as the first run could not judge may
 * be new among the survivors: those were never known to be killed.
 */
function killsFewer({ context }: FixJob, survivors: readonly Mutant[]): boolean {
  const { survivors: before, counts } = resultOf(context, "mutator");
  const known = new Set(before.map(mutantKey));
  return survivors.filter((mutant) => !known.has(mutantKey(mutant))).length > counts.flakyKills + counts.errors;
}

/**
 * Checks a commit of new tests: only tests, only added to, none lost, and what they kill. Only a test in
 * a changed file that fails twice is a suspected bug. A failure in another file counts as unstable.
 */
export async function checkNewTests(job: FixJob, head: string): Promise<TestsCheck> {
  const { context, checkout } = job;
  const { adapter } = checkout;
  const { baseline } = resultOf(context, "mutator");
  const paths = await checkout.paths(head);
  if (!isTestOnlyDiff(paths, adapter)) {
    const others = paths.filter((path) => !adapter.isTestPath(path));
    return { state: "stopped", reason: `Tirion changed files that are not tests: ${others.join(", ")}` };
  }
  const changed = await checkout.changedTests(head);
  if (changed.length > 0) return { state: "stopped", reason: describeTestProblems(changed) };
  const { repeated, once, lost } = await checkSuite(job, baseline);
  if (lost.length > 0) return { state: "stopped", reason: `Tirion removed or skipped tests: ${lost.join(", ")}` };
  const isUntouched = (test: TestRef): boolean => classifyNewTestFailure(test, baseline, paths, adapter) === "untouched";
  const failures = repeated.filter((test) => !isUntouched(test));
  if (failures.length > 0) return { state: "suspected-bug", head, failures };
  const unstable = once.filter((test) => !isUntouched(test));
  if (unstable.length > 0) {
    return { state: "stopped", reason: `tests in changed files are unstable, they failed in one of two runs: ${namesOf(unstable).join(", ")}` };
  }
  const untouched = [...repeated, ...once];
  if (untouched.length > 0) {
    context.deps.log(`fixer: ignored failing tests in files that the new tests did not touch: ${namesOf(untouched).join(", ")}`);
  }
  const survivors = await remainingSurvivors(job, [...baseline.flaky, ...untouched]);
  if (killsFewer(job, survivors)) return { state: "stopped", reason: "the new tests kill fewer mutants than before" };
  return { state: "tested", head, survivors };
}

/** Checks a fix of SonarQube issues: the allowed lines only, tests only added to, none lost or failing twice. */
export async function checkIssueFix(job: FixJob, head: string): Promise<FixCheck> {
  const { context, checkout } = job;
  const { files } = resultOf(context, "intake");
  const { baseline } = resultOf(context, "mutator");
  const outside = await checkout.outsideOf(files, head);
  if (outside.length > 0) return { ok: false, reason: `Tirion changed more than the allowed lines: ${outside.join(", ")}` };
  const changed = await checkout.changedTests(head);
  if (changed.length > 0) return { ok: false, reason: describeTestProblems(changed) };
  // The source changed, so a failure in any file counts.
  const { repeated, lost } = await checkSuite(job, baseline);
  if (repeated.length + lost.length > 0) {
    return { ok: false, reason: `tests fail or are gone after the fix: ${[...namesOf(repeated), ...lost].join(", ")}` };
  }
  return { ok: true };
}

/**
 * Checks a changed version of a `ready` fix with the checks of its source. New tests must still kill
 * every mutant that the fix killed. `survivors` are the mutants still alive, none for the analyst.
 */
export async function checkReadyFix(
  job: FixJob,
  fix: ReadyFix,
  head: string,
): Promise<{ ok: true; survivors: Mutant[] } | { ok: false; reason: string }> {
  if (fix.source === "analyst") {
    const check = await checkIssueFix(job, head);
    return check.ok ? { ok: true, survivors: [] } : check;
  }
  const check = await checkNewTests(job, head);
  if (check.state === "stopped") return { ok: false, reason: check.reason };
  if (check.state === "suspected-bug") {
    return { ok: false, reason: `new tests fail on the current code: ${namesOf(check.failures).join(", ")}` };
  }
  const alive = new Set(check.survivors.map(mutantKey));
  const lost = fix.killed.filter((mutant) => alive.has(mutantKey(mutant)));
  if (lost.length > 0) {
    const names = lost.map(({ file, line, mutator }) => `${file}:${String(line)} ${mutator}`);
    return { ok: false, reason: `mutants that were killed survive again: ${names.join(", ")}` };
  }
  return { ok: true, survivors: check.survivors };
}
