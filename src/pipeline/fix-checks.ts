import type { Mutant, TestCase } from "../adapters/types.ts";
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

/** Mutates the same lines again, with the new tests. */
async function remainingSurvivors({ context, checkout, meter }: FixJob): Promise<Mutant[]> {
  const { files } = resultOf(context, "intake");
  const { baseline } = resultOf(context, "mutator");
  // The same limit as the first time gives the same mutants. They are not counted twice.
  const budget = { mutants: context.deps.config.budgets.mutantsPerCommit, timeoutMs: Math.max(1, meter.remainingMs) };
  const result = await meter.time(() => checkout.adapter.mutate(sourceFiles(files, checkout.adapter), budget));
  if (result.status === "unsupported") throw new Error(`the new tests could not be checked: ${result.reason}`);
  return accountKills(result.mutants, baseline.flaky).survived;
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

/** Checks a commit of new tests: only tests, only added to, none lost, and what they kill. */
export async function checkNewTests(job: FixJob, head: string): Promise<TestsCheck> {
  const { context, checkout, meter } = job;
  const { adapter } = checkout;
  const { baseline } = resultOf(context, "mutator");
  const paths = await checkout.paths(head);
  if (!isTestOnlyDiff(paths, adapter)) {
    const others = paths.filter((path) => !adapter.isTestPath(path));
    return { state: "stopped", reason: `Tirion changed files that are not tests: ${others.join(", ")}` };
  }
  const changed = await checkout.changedTests(head);
  if (changed.length > 0) return { state: "stopped", reason: describeTestProblems(changed) };
  const { failed, lost } = await meter.time(() => checkout.test(baseline));
  if (lost.length > 0) return { state: "stopped", reason: `Tirion removed or skipped tests: ${lost.join(", ")}` };
  const failures = failed.filter((test) => classifyNewTestFailure(test, baseline, paths, adapter) === "suspected-bug");
  if (failures.length > 0) return { state: "suspected-bug", head, failures };
  const survivors = await remainingSurvivors(job);
  if (killsFewer(job, survivors)) return { state: "stopped", reason: "the new tests kill fewer mutants than before" };
  return { state: "tested", head, survivors };
}

/** Checks a fix of SonarQube issues: the allowed lines only, tests only added to, none lost or failing. */
export async function checkIssueFix({ context, checkout, meter }: FixJob, head: string): Promise<FixCheck> {
  const { files } = resultOf(context, "intake");
  const { baseline } = resultOf(context, "mutator");
  const outside = await checkout.outsideOf(files, head);
  if (outside.length > 0) return { ok: false, reason: `Tirion changed more than the allowed lines: ${outside.join(", ")}` };
  const changed = await checkout.changedTests(head);
  if (changed.length > 0) return { ok: false, reason: describeTestProblems(changed) };
  const paths = await checkout.paths(head);
  const { failed, lost } = await meter.time(() => checkout.test(baseline));
  const broken = failed
    .filter((test) => !["flaky", "known-failure"].includes(classifyNewTestFailure(test, baseline, paths, checkout.adapter)))
    .map(({ file, name }) => `${file}: ${name}`);
  if (broken.length + lost.length > 0) {
    return { ok: false, reason: `tests fail or are gone after the fix: ${[...broken, ...lost].join(", ")}` };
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
    const names = check.failures.map(({ file, name }) => `${file}: ${name}`);
    return { ok: false, reason: `new tests fail on the current code: ${names.join(", ")}` };
  }
  const alive = new Set(check.survivors.map(mutantKey));
  const lost = fix.killed.filter((mutant) => alive.has(mutantKey(mutant)));
  if (lost.length > 0) {
    const names = lost.map(({ file, line, mutator }) => `${file}:${String(line)} ${mutator}`);
    return { ok: false, reason: `mutants that were killed survive again: ${names.join(", ")}` };
  }
  return { ok: true, survivors: check.survivors };
}
