import { join } from "node:path";
import { queueNewCommits } from "./intake.ts";
import { runCommitStep, runReporterStep } from "./steps.ts";
import type { PipelineDeps } from "./types.ts";
import { loadUnfinishedBatch, runBatch, WORKFLOW_FILE, type BatchSteps, type SavedBatch } from "./workflow.ts";

/** The workflow to continue, unless it belongs to a ledger that was deleted. */
function unfinishedBatch({ ledger }: PipelineDeps, file: string): SavedBatch | undefined {
  const saved = loadUnfinishedBatch(file);
  const queued = new Set(ledger.entries().flatMap((entry) => (entry.type === "queued" ? [entry.sha] : [])));
  return saved?.shas.every((sha) => queued.has(sha)) ? saved : undefined;
}

/**
 * The first commit identifies the batch. It can be the first again after the Reporter has finished,
 * when it was left open or put back into the queue. The Reporter then needs a key of its own.
 */
function newBatchId({ ledger }: PipelineDeps, first: string): string {
  const base = `batch-${first}`;
  let id = base;
  for (let round = 2; ["done", "parked"].includes(ledger.status(`${id}:reporter`).state); round += 1) {
    id = `${base}-r${String(round)}`;
  }
  return id;
}

async function nextBatch(deps: PipelineDeps, file: string): Promise<SavedBatch | undefined> {
  const unfinished = unfinishedBatch(deps, file);
  if (unfinished !== undefined) {
    deps.log("continuing the interrupted run");
    return unfinished;
  }
  await queueNewCommits(deps);
  const shas = deps.ledger.queue();
  const [first] = shas;
  return first === undefined ? undefined : { id: newBatchId(deps, first), shas };
}

/**
 * Audits all commits in the queue, then those that were merged meanwhile, until none is left or
 * the time is up. Continues where a killed run stopped. Returns the number of audited commits.
 */
export async function runPipeline(deps: PipelineDeps): Promise<number> {
  const file = join(deps.git.dir, WORKFLOW_FILE);
  let commits = 0;
  for (;;) {
    const batch = await nextBatch(deps, file);
    if (batch === undefined) return commits;
    const steps: BatchSteps = {
      commit: (sha, stage) => runCommitStep(deps, sha, stage),
      reporter: ({ id, shas }) => runReporterStep(deps, id, shas),
    };
    await runBatch(file, batch, steps, deps.trace);
    const left = new Set(deps.ledger.queue());
    commits += batch.shas.filter((sha) => !left.has(sha)).length;
    if (deps.timeUp?.() === true) return commits;
  }
}
