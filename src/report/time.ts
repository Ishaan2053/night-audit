import { clockTime, duration, localTime } from "../heartbeat/format.ts";
import { stepRuns } from "../heartbeat/steps.ts";
import type { LedgerEntry } from "../ledger/entries.ts";
import { shortSha } from "../pipeline/types.ts";
import type { NightReport } from "./build.ts";
import { nightOf } from "./night.ts";

const MINUTE = 60_000;

/** The time between start and end of every step of these commits. A step without an end does not count. */
export function stepTime(entries: readonly LedgerEntry[], shas: readonly string[]): number {
  const labels = new Set(shas.map(shortSha));
  return stepRuns(entries).reduce((total, { label, startedAt, endedAt }) => {
    if (endedAt === undefined || !labels.has(label.split(" ")[0] ?? "")) return total;
    return total + Math.max(0, Date.parse(endedAt) - Date.parse(startedAt));
  }, 0);
}

/** Local time: `HH:MM` for a moment of the night, with the date for any other. */
export function nightTime(moment: string, night: string): string {
  return nightOf(moment) === night ? clockTime(moment) : localTime(moment);
}

/** Such as `working 1 h 40 min, waiting 55 min`. Waiting is the time of the steps that was not working. */
export function timeUsed({ used, stepMs }: NightReport): string {
  // Whole minutes, as in the budget.
  const working = Math.round(used.minutes) * MINUTE;
  return `working ${duration(working)}, waiting ${duration(Math.max(0, stepMs - working))}`;
}
