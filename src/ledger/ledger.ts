import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import {
  COMMIT_STAGES,
  isCommitStage,
  isEffectKey,
  isSha,
  isStepKey,
  type CommitStage,
  type EffectKey,
  type FailureCause,
  type JsonValue,
  type LedgerEntry,
  type LedgerEvent,
  type StepKey,
} from "./entries.ts";
import { Journal } from "./journal.ts";
import { acquireLock } from "./lock.ts";
import { LedgerView } from "./view.ts";

/** Default location, relative to the audited repository. */
export const LEDGER_FILE = ".nightaudit/ledger.jsonl";

/** What a lookup of the outside world found out about an interrupted effect. */
export type Reconciled<T> = { happened: true; result: T } | { happened: false };

/** What else is known about a parked step. */
export interface ParkDetails {
  cause?: FailureCause;
  /** What the step found out before it failed. */
  result?: JsonValue;
}

export interface LedgerOptions {
  now?: () => Date;
}

/**
 * Record of every step and external effect. Results and reasons are stored as plain text:
 * never pass a secret.
 */
export class Ledger extends LedgerView {
  readonly #journal: Journal;
  readonly #release: () => void;
  readonly #now: () => Date;
  readonly #running = new Set<string>();

  /** Use `openLedger`, which takes the lock first. */
  constructor(journal: Journal, entries: readonly LedgerEntry[], release: () => void, now: () => Date) {
    super(entries);
    this.#journal = journal;
    this.#release = release;
    this.#now = now;
  }

  /** Adds commits to the queue, oldest first. Commits that were ever queued are ignored. */
  enqueue(shas: readonly string[]): void {
    for (const sha of shas) {
      if (!isSha(sha)) throw new Error(`Invalid commit SHA "${sha}"`);
      if (!this.isQueued(sha)) this.#record({ type: "queued", sha });
    }
  }

  /** Starts a step, or starts it again after an interruption. */
  begin(key: StepKey): void {
    this.#assertOpenStep(key);
    this.#record({ type: "step", key, state: "started" });
  }

  complete(key: StepKey, result: JsonValue): void {
    this.#assertOpenStep(key);
    if (this.status(key).state !== "started") throw new Error(`Step ${key} was not started`);
    this.#record({ type: "step", key, state: "done", result });
  }

  /** Gives up on a step, started or not. This finishes the commit: it leaves the queue until `retry`. */
  park(key: StepKey, reason: string, { cause, result }: ParkDetails = {}): void {
    this.#assertOpenStep(key);
    const details = { ...(cause !== undefined && { cause }), ...(result !== undefined && { result }) };
    this.#record({ type: "step", key, state: "parked", reason, ...details });
  }

  /** Records that a started step failed and will be tried again. `begin` starts the next try. */
  markRetrying(key: StepKey, reason: string): void {
    this.#assertOpenStep(key);
    if (this.status(key).state !== "started") throw new Error(`Step ${key} was not started`);
    this.#record({ type: "step", key, state: "retrying", reason });
  }

  /** Puts a finished commit back into the queue. Its stages run again from `from` onwards. */
  retry(sha: string, from: CommitStage): void {
    if (!isSha(sha)) throw new Error(`Invalid commit SHA "${sha}"`);
    if (!isCommitStage(from)) throw new Error(`Unknown stage "${String(from)}"`);
    if (!this.isQueued(sha) || this.queue().includes(sha)) throw new Error(`Commit ${sha} is not finished`);
    // A stage that stays parked can never run, so the commit could not finish again.
    const kept = COMMIT_STAGES.slice(0, COMMIT_STAGES.indexOf(from));
    const parked = kept.find((stage) => this.status(`${sha}:${stage}`).state === "parked");
    if (parked !== undefined) throw new Error(`Commit ${sha} is parked at ${parked}, before ${from}`);
    this.#record({ type: "retry", sha, from });
  }

  /**
   * Performs an external effect once and returns its result; later calls return the recorded
   * result. When an earlier attempt started but has no recorded success (a crash, or `fn`
   * threw), `reconcile` looks up whether it happened, and `fn` runs only if it did not.
   * A `reconcile` that cannot tell must throw, which leaves the effect unresolved.
   */
  async once<T extends JsonValue>(
    key: EffectKey,
    fn: () => T | Promise<T>,
    reconcile: () => Reconciled<T> | Promise<Reconciled<T>>,
  ): Promise<T> {
    if (!isEffectKey(key)) throw new Error(`Invalid effect key "${String(key)}": expected sha:stage:effect`);
    const status = this.effectStatus(key);
    // The caller that reads a result is the one that recorded it, so it knows the type.
    if (status.state === "done") return status.result as T;
    if (this.#running.has(key)) throw new Error(`Effect ${key} is already running`);
    this.#running.add(key);
    try {
      const earlier = status.state === "started" ? await reconcile() : { happened: false as const };
      const result = earlier.happened ? earlier.result : await this.#perform(key, fn);
      this.#record({ type: "effect", key, state: "done", result });
      return result;
    } finally {
      this.#running.delete(key);
    }
  }

  /** Releases the lock. The ledger cannot be written to afterwards. */
  close(): void {
    this.#journal.close();
    this.#release();
  }

  async #perform<T>(key: string, fn: () => T | Promise<T>): Promise<T> {
    this.#record({ type: "effect", key, state: "started" });
    return await fn();
  }

  #assertOpenStep(key: StepKey): void {
    if (!isStepKey(key)) throw new Error(`Invalid step key "${String(key)}": expected sha:stage`);
    const { state } = this.status(key);
    if (state === "done" || state === "parked") throw new Error(`Step ${key} is already ${state}`);
  }

  #record(event: LedgerEvent): void {
    const entry: LedgerEntry = { at: this.#now().toISOString(), ...event };
    this.#journal.append(entry);
    this.apply(entry);
  }
}

/**
 * Opens the ledger for writing, creating it when missing. Throws a `LedgerLockedError` when
 * another process has it open.
 */
export function openLedger(path: string, options: LedgerOptions = {}): Ledger {
  mkdirSync(dirname(path), { recursive: true });
  const release = acquireLock(path);
  try {
    const { journal, entries } = Journal.open(path);
    return new Ledger(journal, entries, release, options.now ?? (() => new Date()));
  } catch (error) {
    release();
    throw error;
  }
}
