import type { LedgerEntry } from "../ledger/entries.ts";
import { shortSha } from "../pipeline/types.ts";

/** One start of a step. After a kill, the same step has another one. */
export interface StepRun {
  /** Such as `abc1234 fixer`. */
  label: string;
  startedAt: string;
  endedAt?: string;
  /** `open`: it is running, or was when the process died. `interrupted`: it was started again later. */
  state: "open" | "interrupted" | "done" | "parked";
  reason?: string;
}

/** `batch-<sha>:reporter` covers several commits, so it has no commit in its label. */
function labelOf(key: string): string {
  const [sha = "", stage = ""] = key.split(":");
  return sha.startsWith("batch-") ? stage : `${shortSha(sha)} ${stage}`;
}

/** Every start of a step in the ledger, oldest first. */
export function stepRuns(entries: readonly LedgerEntry[]): StepRun[] {
  const runs: StepRun[] = [];
  const latest = new Map<string, StepRun>();
  for (const entry of entries) {
    if (entry.type !== "step") continue;
    const open = latest.get(entry.key);
    if (entry.state === "started") {
      if (open !== undefined) open.state = "interrupted";
      const run: StepRun = { label: labelOf(entry.key), startedAt: entry.at, state: "open" };
      latest.set(entry.key, run);
      runs.push(run);
    } else if (open !== undefined) {
      open.state = entry.state;
      open.endedAt = entry.at;
      if (entry.state === "parked") open.reason = entry.reason;
    }
  }
  return runs;
}

/** The step that is running, when the process that wrote the ledger is alive. */
export function openStep(entries: readonly LedgerEntry[]): StepRun | undefined {
  const last = stepRuns(entries).at(-1);
  return last?.state === "open" ? last : undefined;
}
