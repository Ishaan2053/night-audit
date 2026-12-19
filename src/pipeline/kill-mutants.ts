import type { Mutant, RepoAdapter, TestCase } from "../adapters/types.ts";
import { rankMutants, triageOf, type Triage } from "../agents/triage.ts";
import { killMutantsPrompt } from "../tirion/prompts.ts";
import { askTirion } from "./ask-tirion.ts";
import { classifyTirion, describeError, StepFailure, StepLeftOpen } from "./failure.ts";
import { checkNewTests, type TestsCheck } from "./fix-checks.ts";
import type { AcceptedRun, FixJob } from "./fixer.ts";
import { mutantKey, nextStepForSurvivor, recordAttempt, type MutantAttempts } from "./guardrails.ts";
import { resultOf, shortSha, type FailedTest, type FixOutcome } from "./types.ts";

const MAX_FAILURE_LENGTH = 2000;

/** What one attempt led to. A tested attempt has the run that did the work. */
type Attempt =
  | Exclude<TestsCheck, { state: "tested" }>
  | (Extract<TestsCheck, { state: "tested" }> & { run: AcceptedRun })
  | { state: "unchanged" };

async function attemptKill(job: FixJob, mutants: readonly Mutant[], previous: string): Promise<Attempt> {
  const { context, checkout, meter, sessions, triage } = job;
  const { adapter, worktree } = checkout;
  const { mustNeverBreak } = context.deps.config.scope;
  const { brief } = resultOf(context, "analyst");
  const prompt = killMutantsPrompt({ mutants, adapter, mustNeverBreak, brief, triage });
  const run = await askTirion(context.deps, meter, { name: `${shortSha(context.sha)}-mutator`, cwd: worktree.dir, prompt, sessions });
  if (run.status === "parked") {
    const reason = `Tirion stopped (${run.reason}): ${run.detail}`;
    const failure = classifyTirion(run);
    if (failure !== undefined) throw new StepFailure(reason, failure);
    return { state: "stopped", reason };
  }

  const head = await checkout.commit(`test: cover code from ${shortSha(context.sha)}\n\nWritten by Tirion for Night Audit.`);
  if (head === previous) return { state: "unchanged" };
  const check = await checkNewTests(job, head);
  return check.state === "tested" ? { ...check, run: { prompt, finalText: run.finalText } } : check;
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

function describeFailures(adapter: RepoAdapter, failures: readonly TestCase[]): FailedTest[] {
  return failures.map(({ file, name, failure = "" }) => {
    const command = adapter.testCommand(file);
    return { file, name, output: failure.slice(0, MAX_FAILURE_LENGTH), ...(command !== undefined && { command }) };
  });
}

/** A mutant that the triage finds likely equivalent gets one attempt at most. */
function attemptLimit(triage: Triage | undefined, mutant: Mutant, maxAttemptsPerMutant: number): number {
  return triageOf(triage, mutant)?.equivalent === "likely" ? Math.min(1, maxAttemptsPerMutant) : maxAttemptsPerMutant;
}

function skipReason(unkilled: readonly Mutant[], isSkipped: (mutant: Mutant) => boolean): string {
  const earlier = unkilled.filter(isSkipped).length;
  // Not "likely equivalent": only the triage can say that, and the report shows what it said.
  if (earlier === 0) return "tried as often as allowed";
  return earlier === unkilled.length ? "tried on an earlier night" : `tried as often as allowed or on an earlier night (${String(earlier)})`;
}

/**
 * Has Tirion write tests until every mutant is killed or was tried often enough. Survivors that the
 * memory knows from an earlier night are not tried. When nothing stopped the work early, the memory
 * learns the mutants that reached their attempt limit, and forgets those that the new tests kill.
 */
export async function killMutants(job: FixJob): Promise<FixOutcome> {
  const { context, checkout, branch, base, meter, triage, memory } = job;
  const { survivors } = resultOf(context, "mutator");
  const { maxAttemptsPerMutant } = context.deps.config.budgets;
  const limitOf = (mutant: Mutant): number => attemptLimit(triage, mutant, maxAttemptsPerMutant);
  const isSkipped = (mutant: Mutant): boolean => memory?.skipped.has(mutantKey(mutant)) === true;
  let attempts: MutantAttempts = {};
  let unkilled: Mutant[] = survivors;
  let head = base;
  let stopped = "";
  while (stopped === "") {
    const open = unkilled.filter((mutant) => !isSkipped(mutant) && nextStepForSurvivor(mutant, attempts, limitOf(mutant)) === "attempt");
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
      return { state: "suspected-bug", branch, head: result.head, failures: describeFailures(checkout.adapter, result.failures) };
    }
    if (result.state === "stopped") stopped = result.reason;
    else if (result.state === "tested" && result.survivors.length < unkilled.length) {
      ({ head, survivors: unkilled } = result);
      Object.assign(job.accepted, result.run);
    } else await checkout.reset(head);
  }
  const left = new Set(unkilled.map(mutantKey));
  const killed = survivors.filter((mutant) => !left.has(mutantKey(mutant)));
  if (stopped === "" && memory !== undefined) {
    await memory.remember(unkilled.filter((mutant) => !isSkipped(mutant) && (attempts[mutantKey(mutant)] ?? 0) >= limitOf(mutant)));
    await memory.forget(killed);
  }
  if (head === base) {
    if (stopped !== "") return { state: "parked", reason: stopped };
    return { state: "none", reason: `${String(unkilled.length)} mutants unkilled, skipped: ${skipReason(unkilled, isSkipped)}`, attempts };
  }
  return { state: "ready", branch, head, killed, unkilled, issues: [], note: stopped, attempts };
}
