import type { JsonValue, LedgerEntry, StepKey } from "./entries.ts";
import { readJournal } from "./journal.ts";

/** The last stage that runs per commit. The Reporter after it covers a whole night. */
export const FINAL_STAGE = "gatekeeper";

export type EffectStatus =
  | { state: "none" }
  | { state: "started"; at: string }
  | { state: "done"; at: string; result: JsonValue };

export type StepStatus = EffectStatus | { state: "parked"; at: string; reason: string };

export interface ParkedStep {
  sha: string;
  stage: string;
  reason: string;
  at: string;
}

function splitStepKey(key: string): { sha: string; stage: string } {
  const separator = key.indexOf(":");
  return { sha: key.slice(0, separator), stage: key.slice(separator + 1) };
}

/** What the entries of a ledger add up to. */
export class LedgerView {
  readonly #entries: LedgerEntry[] = [];
  readonly #queued = new Set<string>();
  readonly #finished = new Set<string>();
  readonly #steps = new Map<string, StepStatus>();
  readonly #effects = new Map<string, EffectStatus>();

  constructor(entries: readonly LedgerEntry[]) {
    for (const entry of entries) this.apply(entry);
  }

  /** Every entry, oldest first. */
  entries(): readonly LedgerEntry[] {
    return [...this.#entries];
  }

  status(key: StepKey): StepStatus {
    return this.#steps.get(key) ?? { state: "none" };
  }

  /** Commits still to be audited, oldest first, including one that was interrupted. */
  queue(): string[] {
    return [...this.#queued].filter((sha) => !this.#finished.has(sha));
  }

  /**
   * The newest queued commit that is finished along with every commit queued before it.
   * A commit is finished once its final stage is done or any of its stages is parked.
   */
  lastAuditedSha(): string | undefined {
    let last: string | undefined;
    for (const sha of this.#queued) {
      if (!this.#finished.has(sha)) break;
      last = sha;
    }
    return last;
  }

  /** Every parked step, oldest first. */
  parked(): ParkedStep[] {
    return this.#entries.flatMap((entry) =>
      entry.type === "step" && entry.state === "parked"
        ? [{ ...splitStepKey(entry.key), reason: entry.reason, at: entry.at }]
        : [],
    );
  }

  protected isQueued(sha: string): boolean {
    return this.#queued.has(sha);
  }

  protected effectStatus(key: string): EffectStatus {
    return this.#effects.get(key) ?? { state: "none" };
  }

  protected apply(entry: LedgerEntry): void {
    this.#entries.push(entry);
    if (entry.type === "queued") this.#queued.add(entry.sha);
    else if (entry.type === "effect") this.#effects.set(entry.key, entry);
    else {
      this.#steps.set(entry.key, entry);
      const { sha, stage } = splitStepKey(entry.key);
      if (entry.state === "parked" || (entry.state === "done" && stage === FINAL_STAGE)) this.#finished.add(sha);
    }
  }
}

/** Reads a ledger without locking or repairing it, so it also works while a run is alive. */
export function readLedger(path: string): LedgerView {
  return new LedgerView(readJournal(path).entries);
}
