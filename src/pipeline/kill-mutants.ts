import type { Mutant, TestCase } from "../adapters/types.ts";
import { rankMutants, triageOf, type Triage } from "../agents/triage.ts";
import { isTestOnlyDiff } from "../git/diff.ts";
import { killMutantsPrompt } from "../tirion/prompts.ts";
import { askTirion } from "./ask-tirion.ts";
import { sourceFiles } from "./checkout.ts";
import { classifyTirion, describeError, StepFailure, StepLeftOpen } from "./failure.ts";
import type { FixJob } from "./fixer.ts";
import {
  accountKills,
  classifyNewTestFailure,
  mutantKey,
  nextStepForSurvivor,
  recordAttempt,
  type MutantAttempts,
} from "./guardrails.ts";
import { describeTestProblems } from "./test-rules.ts";
import { resultOf, shortSha, type FixOutcome } from "./types.ts";

const MAX_FAILURE_LENGTH = 2000;

/** What one attempt led to. */
type Attempt =
  | { state: "tested"; head: string; survivors: Mutant[] }
  | { state: "unchanged" }
  | { state: "suspected-bug"; head: string; failures: TestCase[] }
  | { state: "stopped"; reason: string };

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

async function attemptKill(job: FixJob, mutants: readonly Mutant[], previous: string): Promise<Attempt> {
  const { context, checkout, meter, sessions, triage } = job;
  const { adapter, worktree } = checkout;
  const { baseline } = resultOf(context, "mutator");
  const { mustNeverBreak } = context.deps.config.scope;
  const { brief } = resultOf(context, "analyst");
  const run = await askTirion(context.deps, meter, {
    name: `${shortSha(context.sha)}-mutator`,
    cwd: worktree.dir,
    prompt: killMutantsPrompt({ mutants, adapter, mustNeverBreak, brief, triage }),
    sessions,
  });
  if (run.status === "parked") {
    const reason = `Tirion stopped (${run.reason}): ${run.detail}`;
    const failure = classifyTirion(run);
    if (failure !== undefined) throw new StepFailure(reason, failure);
    return { state: "stopped", reason };
  }

  const head = await checkout.commit(`test: cover code from ${shortSha(context.sha)}\n\nWritten by Tirion for Night Audit.`);
  if (head === previous) return { state: "unchanged" };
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

/** After an accepted attempt, an error only ends the work: the tests so far are kept. */
async function attemptOrStop(job: FixJob, mutants: readonly Mutant[], previous: string): Promise<Attempt> {
  try {
    return await attemptKill(job, mutants, previous);
  } catch (error) {
    if (previous === job.base || error instanceof StepLeftOpen) throw error;
    return { state: "stopped", reason: describeError(error) };
  }
}

function describeFailures(failures: readonly TestCase[]): { file: string; name: string; output: string }[] {
  return failures.map(({ file, name, failure = "" }) => ({ file, name, output: failure.slice(0, MAX_FAILURE_LENGTH) }));
}

/** A mutant that the triage finds likely equivalent gets one attempt at most. */
function attemptLimit(triage: Triage | undefined, mutant: Mutant, maxAttemptsPerMutant: number): number {
  return triageOf(triage, mutant)?.equivalent === "likely" ? Math.min(1, maxAttemptsPerMutant) : maxAttemptsPerMutant;
}

/** Has Tirion write tests until every mutant is killed or was tried often enough. */
export async function killMutants(job: FixJob): Promise<FixOutcome> {
  const { context, checkout, branch, base, meter, triage } = job;
  const { survivors } = resultOf(context, "mutator");
  const { maxAttemptsPerMutant } = context.deps.config.budgets;
  let attempts: MutantAttempts = {};
  let unkilled: Mutant[] = survivors;
  let head = base;
  let stopped = "";
  while (stopped === "") {
    const open = unkilled.filter(
      (mutant) => nextStepForSurvivor(mutant, attempts, attemptLimit(triage, mutant, maxAttemptsPerMutant)) === "attempt",
    );
    const targets = rankMutants(open, triage);
    if (targets.length === 0) break;
    const exhausted = meter.exhausted(["minutes", "tirionRuns"]);
    if (exhausted.length > 0) {
      stopped = `budget used up: ${exhausted.join(", ")}`;
      break;
    }
    const result = await attemptOrStop(job, targets, head);
    attempts = recordAttempt(attempts, targets);
    if (result.state === "suspected-bug") {
      return { state: "suspected-bug", branch, head: result.head, failures: describeFailures(result.failures) };
    }
    if (result.state === "stopped") stopped = result.reason;
    else if (result.state === "tested" && result.survivors.length < unkilled.length) {
      ({ head, survivors: unkilled } = result);
    } else await checkout.reset(head);
  }
  if (head === base) {
    if (stopped !== "") return { state: "parked", reason: stopped };
    return { state: "none", reason: `${String(unkilled.length)} mutants unkilled, skipped: likely equivalent` };
  }
  const left = new Set(unkilled.map(mutantKey));
  const killed = survivors.filter((mutant) => !left.has(mutantKey(mutant)));
  return { state: "ready", branch, head, killed, unkilled, issues: [], note: stopped };
}
