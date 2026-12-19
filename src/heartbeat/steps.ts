import type { LedgerEntry } from "../ledger/entries.ts";
import { shortSha } from "../pipeline/types.ts";

/** One start of a step. After a kill or a failure that is tried again, the same step has another one. */
export interface StepRun {
  /** Such as `abc1234 fixer`. */
  label: string;
  /** The short SHA of its commit; none for a step that covers several commits. */
  sha?: string;
  startedAt: string;
  endedAt?: string;
  /**
   * `open`: it is running, or was when the process died. `interrupted`: it was started again later.
   * `retrying`: it failed, and the step is or was going to be started again.
   */
  state: "open" | "interrupted" | "retrying" | "done" | "parked";
  reason?: string;
}

/** `batch-<sha>:reporter` covers several commits, so it has no commit in its label. */
function labelOf(key: string): string {
  const [sha = "", stage = ""] = key.split(":");
  return sha.startsWith("batch-") ? stage : `${shortSha(sha)} ${stage}`;
}

function shaOf(key: string): string | undefined {
  const [sha = ""] = key.split(":");
  return sha === "" || sha.startsWith("batch-") ? undefined : shortSha(sha);
}

/** Every start of a step in the ledger, oldest first. */
export function stepRuns(entries: readonly LedgerEntry[]): StepRun[] {
  const runs: StepRun[] = [];
  const latest = new Map<string, StepRun>();
  for (const entry of entries) {
    if (entry.type !== "step") continue;
    const previous = latest.get(entry.key);
    if (entry.state === "started") {
      if (previous?.state === "open") previous.state = "interrupted";
      const run: StepRun = { label: labelOf(entry.key), startedAt: entry.at, state: "open" };
      const sha = shaOf(entry.key);
      if (sha !== undefined) run.sha = sha;
      latest.set(entry.key, run);
      runs.push(run);
    } else if (previous !== undefined) {
      previous.state = entry.state;
      previous.endedAt = entry.at;
      if (entry.state !== "done") previous.reason = entry.reason;
    }
  }
  return runs;
}

/** The step that is running or waits for its next try, when the process that wrote the ledger is alive. */
export function openStep(entries: readonly LedgerEntry[]): StepRun | undefined {
  const last = stepRuns(entries).at(-1);
  return last?.state === "open" || last?.state === "retrying" ? last : undefined;
}
