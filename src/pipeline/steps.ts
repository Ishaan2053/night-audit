import type { JsonValue, StepKey } from "../ledger/entries.ts";
import { analystStage } from "./analyst.ts";
import { confirmFixes } from "./confirm.ts";
import { classifyFailure, describeError, StepFailure, StepLeftOpen } from "./failure.ts";
import { fixerStage } from "./fixer.ts";
import { gatekeeperStage } from "./gatekeeper.ts";
import { intakeStage } from "./intake.ts";
import { mutatorStage } from "./mutator.ts";
import { summarize } from "./reporter.ts";
import { COMMIT_STAGES, shortSha, type CommitStage, type PipelineDeps, type StageContext, type StageResults } from "./types.ts";

const STAGES: { readonly [S in CommitStage]: (context: StageContext) => Promise<StageResults[S]> } = {
  intake: intakeStage,
  analyst: analystStage,
  mutator: mutatorStage,
  fixer: fixerStage,
  gatekeeper: gatekeeperStage,
};

const MINUTE_MS = 60_000;
/** The waits before a step is tried again after a temporary failure of the machine. Then it is parked. */
const RETRY_DELAYS_MS = [1, 5, 15].map((minutes) => minutes * MINUTE_MS);

/**
 * `skipped`: there was nothing to do, because the step or its commit was finished before, or cannot
 * go on in this run. `open`: the step was begun and has to run again in the next run.
 */
export type StepOutcome = "done" | "parked" | "skipped" | "open";

/** From the ledger, so that a kill does not give the step more tries. The `retry` command does. */
function countRetries({ ledger }: PipelineDeps, key: StepKey): number {
  const entries = ledger.entries();
  const reopened = entries.findLastIndex((entry) => entry.type === "retry" && key.startsWith(`${entry.sha}:`));
  return entries.slice(reopened + 1).filter((entry) => entry.type === "step" && entry.key === key && entry.state === "retrying").length;
}

/**
 * Records a failed try. Returns how long to wait before the next one, or undefined when the step
 * is parked.
 */
function recordFailure(deps: PipelineDeps, key: StepKey, label: string, error: unknown): number | undefined {
  const { ledger, log } = deps;
  const reason = describeError(error);
  const { cause, retry } = classifyFailure(error);
  const delay = retry ? RETRY_DELAYS_MS[countRetries(deps, key)] : undefined;
  if (delay === undefined) {
    const result = error instanceof StepFailure ? error.result : undefined;
    ledger.park(key, reason, { cause, ...(result !== undefined && { result }) });
    log(`${label}: parked (${reason})`);
    return undefined;
  }
  ledger.markRetrying(key, reason);
  log(`${label}: failed (${reason}); trying again in ${String(delay / MINUTE_MS)} min`);
  return delay;
}

/**
 * Runs one step and records it in the ledger. After a temporary failure of the machine it waits and
 * starts the step again. Any other error in the work parks the step, so the run goes on with the
 * next commit. Only an error of the ledger itself is thrown: without it, no effect is safe.
 */
async function recordStep(deps: PipelineDeps, key: StepKey, label: string, work: () => Promise<unknown>): Promise<StepOutcome> {
  for (;;) {
    const outcome = await tryStep(deps, key, label, work);
    if (typeof outcome === "string") return outcome;
    await deps.clock.sleep(outcome.waitMs);
  }
}

/** One try. Returns the wait when there has to be another. */
async function tryStep(
  deps: PipelineDeps,
  key: StepKey,
  label: string,
  work: () => Promise<unknown>,
): Promise<StepOutcome | { waitMs: number }> {
  const { ledger, log } = deps;
  ledger.begin(key);
  log(`${label}: started`);
  let result: unknown;
  try {
    result = await work();
  } catch (error) {
    if (error instanceof StepLeftOpen) {
      log(`${label}: left for the next run (${error.message})`);
      return "open";
    }
    const waitMs = recordFailure(deps, key, label, error);
    return waitMs === undefined ? "parked" : { waitMs };
  }
  // Stage results are plain data; the ledger stores them as JSON.
  ledger.complete(key, result as JsonValue);
  log(`${label}: done`);
  return "done";
}

/** False after a stage that was left open or skipped. */
function isPreviousDone({ ledger }: PipelineDeps, sha: string, stage: CommitStage): boolean {
  const previous = COMMIT_STAGES[COMMIT_STAGES.indexOf(stage) - 1];
  return previous === undefined || ledger.status(`${sha}:${previous}`).state === "done";
}

/** Whether a step of the commit was started, since its last retry if there was one. */
function isBegun({ ledger }: PipelineDeps, sha: string): boolean {
  const last = ledger
    .entries()
    .findLast((entry) => (entry.type === "retry" && entry.sha === sha) || (entry.type === "step" && entry.key.startsWith(`${sha}:`)));
  return last?.type === "step";
}

/** One step of the workflow: one stage for one commit. */
export async function runCommitStep(deps: PipelineDeps, sha: string, stage: CommitStage): Promise<StepOutcome> {
  const { ledger } = deps;
  const key = `${sha}:${stage}` as const;
  // A commit leaves the queue when one of its stages is parked.
  if (!ledger.queue().includes(sha) || ledger.status(key).state === "done") return "skipped";
  if (!isPreviousDone(deps, sha, stage)) return "skipped";
  // Not begun yet: the commit stays in the queue for the next run.
  if (deps.timeUp?.() === true && !isBegun(deps, sha)) return "skipped";
  return recordStep(deps, key, `${shortSha(sha)} ${stage}`, () => {
    const attempt = ledger.entries().filter((entry) => entry.type === "step" && entry.key === key && entry.state === "started").length;
    return STAGES[stage]({ deps, sha, key, attempt });
  });
}

/** The last step of the workflow: the Reporter, once for all its commits. */
export async function runReporterStep(deps: PipelineDeps, batchId: string, shas: readonly string[]): Promise<StepOutcome> {
  const key = `${batchId}:reporter` as const;
  if (["done", "parked"].includes(deps.ledger.status(key).state)) return "skipped";
  const queue = new Set(deps.ledger.queue());
  const audited = shas.filter((sha) => !queue.has(sha));
  // The time was up before the first commit. The next run uses the same batch id.
  if (audited.length === 0) return "skipped";
  return recordStep(deps, key, "reporter", async () => {
    await confirmFixes(deps);
    const summary = summarize(deps.ledger, audited);
    const { commits, parked, merged } = summary;
    deps.log(`audited ${String(commits)} commits: ${String(merged)} fixes merged, ${String(parked)} commits parked`);
    return summary;
  });
}
