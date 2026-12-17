import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { TirionRun } from "../tirion/run.ts";
import type { Meter } from "./meter.ts";
import type { PipelineDeps } from "./types.ts";

/** Relative to the audited repository, and outside the worktrees, so that a fix never contains one. */
const PROMPT_DIR = ".nightaudit/prompts";

const MINUTE_MS = 60_000;
const RATE_LIMIT_DELAYS_MS = [1, 5, 15, 30].map((minutes) => minutes * MINUTE_MS);
const RATE_LIMIT = /\b429\b|rate.?limit|too many requests|usage limit|overloaded/i;

/** Whether the model provider refused for now. Tirion has no exit code for it, only its error text. */
export function isProviderBusy(run: TirionRun): boolean {
  if (run.status === "done") return false;
  return run.reason === "connection-lost" || (run.reason === "failed" && RATE_LIMIT.test(run.detail));
}

export interface TirionJob {
  /** Names the prompt file. */
  name: string;
  cwd: string;
  prompt: string;
}

/**
 * Gives Tirion a job within what is left of the commit's budget. After a rate limit it waits and
 * continues the same session. Only the time that Tirion runs counts, not the waiting.
 */
export async function askTirion(deps: PipelineDeps, meter: Meter, job: TirionJob): Promise<TirionRun> {
  const promptFile = join(deps.git.dir, PROMPT_DIR, `${job.name}.md`);
  mkdirSync(dirname(promptFile), { recursive: true });
  writeFileSync(promptFile, job.prompt);

  const start = async (resumeSessionId: string | undefined): Promise<TirionRun> => {
    // Halved, because a run that reaches its limit is resumed once with the same limit.
    const timeoutSec = Math.max(1, Math.floor(meter.remainingMs / 2000));
    const run = await meter.time(() => deps.tirion({ cwd: job.cwd, promptFile, timeoutSec, resumeSessionId }));
    meter.spend({ tirionRuns: run.attempts });
    return run;
  };

  let run = await start(undefined);
  for (const delay of RATE_LIMIT_DELAYS_MS) {
    if (!isProviderBusy(run) || meter.exhausted(["minutes", "tirionRuns"]).length > 0) break;
    deps.log(`the model provider is busy; trying again in ${String(delay / MINUTE_MS)} min`);
    await deps.clock.sleep(delay);
    run = await start(run.sessionId);
  }
  return run;
}
