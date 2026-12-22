import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { TirionRun } from "../tirion/run.ts";
import { isProviderBusy, StepFailure, StepLeftOpen } from "./failure.ts";
import type { Meter } from "./meter.ts";
import type { PipelineDeps } from "./types.ts";

/** Relative to the audited repository, and outside the worktrees, so that a fix never contains one. */
export const PROMPT_DIR = ".nightaudit/prompts";

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const CONNECTION_DELAYS_MS = [1, 5, 15, 30].map((minutes) => minutes * MINUTE_MS);
/** Begins the reason of a step that waited for the model provider in vain. An ISO 8601 time follows. */
export const REFUSED_SINCE = "the model provider has refused since ";
/** The first waits after a refusal. A rate limit is usually over by then. */
const REFUSAL_DELAYS_MS = [1, 5, 15].map((minutes) => minutes * MINUTE_MS);
/** Between later tries. A plan limit can last hours. */
const PLAN_DELAY_MS = 20 * MINUTE_MS;

export interface TirionJob {
  /** Names the prompt file. */
  name: string;
  cwd: string;
  prompt: string;
  /** Receives the id of every session, also when the job fails. See `Fix`. */
  sessions: string[];
  /**
   * The session to continue at the first start. When Tirion does not know it, the job starts once
   * more without one, so the prompt must be complete on its own.
   */
  resumeSessionId?: string | undefined;
}

/** The session used last goes to the end, also when it was used before. */
function noteSession(sessions: string[], id: string | undefined): void {
  if (id === undefined) return;
  const earlier = sessions.indexOf(id);
  if (earlier !== -1) sessions.splice(earlier, 1);
  sessions.push(id);
}

/** The waits between the tries of one job. */
class ProviderWaits {
  readonly #deps: PipelineDeps;
  #lostConnections = 0;
  #refusals = 0;
  #firstRefusal: Date | undefined;

  constructor(deps: PipelineDeps) {
    this.#deps = deps;
  }

  /** Waits when another try can help. Returns false when the run is the final answer. */
  async beforeNextTry(run: TirionRun): Promise<boolean> {
    if (run.status === "done") return false;
    if (run.reason === "connection-lost") return this.#afterLostConnection();
    if (!isProviderBusy(run)) return false;
    await this.#afterRefusal(run.detail);
    return true;
  }

  async #afterLostConnection(): Promise<boolean> {
    const { clock, log } = this.#deps;
    const delay = CONNECTION_DELAYS_MS[this.#lostConnections];
    if (delay === undefined) return false;
    this.#lostConnections += 1;
    log(`the connection to the model provider was lost; trying again in ${String(delay / MINUTE_MS)} min`);
    await clock.sleep(delay);
    return true;
  }

  async #afterRefusal(detail: string): Promise<void> {
    const { clock, config, log } = this.#deps;
    const now = clock.now();
    this.#firstRefusal ??= now;
    const since = this.#firstRefusal.toISOString();
    this.#stopWhenTimeIsUp(since);
    const planWaitLeft = this.#firstRefusal.getTime() + config.budgets.planWaitHours * HOUR_MS - now.getTime();
    const short = REFUSAL_DELAYS_MS[this.#refusals];
    this.#refusals += 1;
    const delay = short ?? Math.min(PLAN_DELAY_MS, planWaitLeft);
    if (delay <= 0) {
      throw new StepFailure(`${REFUSED_SINCE}${since}: ${detail}`, { cause: "machine", retry: false });
    }
    log(`the model provider has refused since ${since}; trying again in ${String(Math.ceil(delay / MINUTE_MS))} min`);
    // The long waits are cut into minutes, so that the end of the run is noticed.
    const slice = short ?? MINUTE_MS;
    for (let left = delay; left > 0; left -= slice) {
      await clock.sleep(Math.min(slice, left));
      this.#stopWhenTimeIsUp(since);
    }
  }

  #stopWhenTimeIsUp(since: string): void {
    if (this.#deps.timeUp?.() !== true) return;
    throw new StepLeftOpen(`the time is up and the model provider has refused since ${since}`);
  }
}

/**
 * Gives Tirion a job within what is left of the commit's budget. After a refusal of the model
 * provider or a lost connection it waits and continues the same session. Only the time that Tirion
 * runs counts, not the waiting, and a refused try is not a run.
 *
 * Throws a `StepFailure` when the provider still refuses after `budgets.planWaitHours`, and
 * `StepLeftOpen` when the time of the whole run ends before that.
 */
export async function askTirion(deps: PipelineDeps, meter: Meter, job: TirionJob): Promise<TirionRun> {
  const promptFile = join(deps.git.dir, PROMPT_DIR, `${job.name}.md`);
  mkdirSync(dirname(promptFile), { recursive: true });
  writeFileSync(promptFile, job.prompt);

  const { model } = deps.config.tirion;
  const start = async (resumeSessionId: string | undefined): Promise<TirionRun> => {
    // Halved, because a run that reaches its limit is resumed once with the same limit.
    const timeoutSec = Math.max(1, Math.floor(meter.remainingMs / 2000));
    const run = await meter.time(() => deps.tirion({ cwd: job.cwd, promptFile, timeoutSec, resumeSessionId, model }));
    noteSession(job.sessions, run.sessionId);
    if (!isProviderBusy(run)) meter.spend({ tirionRuns: run.attempts });
    return run;
  };

  const waits = new ProviderWaits(deps);
  let run = await start(job.resumeSessionId);
  if (job.resumeSessionId !== undefined && run.status === "parked" && run.reason === "not-found") {
    deps.log(`Tirion does not know the session ${job.resumeSessionId}; starting a new one`);
    run = await start(undefined);
  }
  while (meter.exhausted(["minutes", "tirionRuns"]).length === 0 && (await waits.beforeNextTry(run))) {
    run = await start(run.sessionId);
  }
  return run;
}
