import type { LedgerView } from "../ledger/view.ts";
import { isTemporary } from "./remote-retry.ts";
import { runPipeline } from "./run.ts";
import type { PipelineDeps } from "./types.ts";

const POLL_MS = 5 * 60_000;

export interface WatchResult {
  /** Commits whose audit finished. */
  commits: number;
  /** Why the last look at `main` failed. It is then not known whether something was merged. */
  problem?: Error;
}

function countFinished(ledger: LedgerView): number {
  return ledger.entries().filter(({ type }) => type === "queued").length - ledger.queue().length;
}

/** One look at `main`, with the audit of what is there. A lost connection must not end the night. */
async function poll(deps: PipelineDeps): Promise<Pick<WatchResult, "problem">> {
  try {
    const commits = await runPipeline(deps);
    if (commits > 0) deps.log(`${String(commits)} commits audited, ${String(deps.ledger.queue().length)} in the queue`);
    else deps.log("nothing merged");
    return {};
  } catch (problem) {
    if (!isTemporary(problem)) throw problem;
    deps.log(`could not look for new commits: ${problem.message}`);
    return { problem };
  }
}

/**
 * Audits what is merged until `end`. When the time is up, the commit in progress is finished and the
 * others stay in the queue for the next run. So does the one in progress while it waits for the model
 * provider. An `end` that has passed only finishes the commit that a killed run had begun.
 */
export async function watch(deps: PipelineDeps, end: Date): Promise<WatchResult> {
  const { clock, ledger, log } = deps;
  const remaining = (): number => end.getTime() - clock.now().getTime();
  const limited: PipelineDeps = { ...deps, timeUp: () => remaining() <= 0 };
  const before = countFinished(ledger);
  for (;;) {
    const result = await poll(limited);
    if (remaining() > 0) await clock.sleep(Math.min(POLL_MS, remaining()));
    if (remaining() > 0) continue;
    const commits = countFinished(ledger) - before;
    log(`the time is up: ${String(commits)} commits audited, ${String(ledger.queue().length)} left for the next run`);
    return { ...result, commits };
  }
}
