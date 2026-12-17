import type { JsonValue, StepKey } from "../ledger/entries.ts";
import { analystStage } from "./analyst.ts";
import { StepLeftOpen } from "./failure.ts";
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

const MAX_REASON_LENGTH = 2000;

/**
 * `skipped`: there was nothing to do, because the step or its commit was finished before, or cannot
 * go on in this run. `open`: the step was begun and has to run again in the next run.
 */
export type StepOutcome = "done" | "parked" | "skipped" | "open";

function describeError(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).slice(0, MAX_REASON_LENGTH);
}

/**
 * Runs one step and records it in the ledger. An error in the work parks the step, so the run goes
 * on with the next commit. Only an error of the ledger itself is thrown: without it, no effect is
 * safe.
 */
async function recordStep(
  { ledger, log }: PipelineDeps,
  key: StepKey,
  label: string,
  work: () => Promise<unknown>,
): Promise<StepOutcome> {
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
    const reason = describeError(error);
    ledger.park(key, reason);
    log(`${label}: parked (${reason})`);
    return "parked";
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

/** One step of the workflow: one stage for one commit. */
export async function runCommitStep(deps: PipelineDeps, sha: string, stage: CommitStage): Promise<StepOutcome> {
  const { ledger } = deps;
  const key = `${sha}:${stage}` as const;
  // A commit leaves the queue when one of its stages is parked.
  if (!ledger.queue().includes(sha) || ledger.status(key).state === "done") return "skipped";
  if (!isPreviousDone(deps, sha, stage)) return "skipped";
  // Not begun yet: the commit stays in the queue for the next run.
  if (deps.timeUp?.() === true && ledger.status(`${sha}:intake`).state === "none") return "skipped";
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
  return recordStep(deps, key, "reporter", () => {
    const summary = summarize(deps.ledger, audited);
    const { commits, parked, merged } = summary;
    deps.log(`audited ${String(commits)} commits: ${String(merged)} fixes merged, ${String(parked)} commits parked`);
    return Promise.resolve(summary);
  });
}
