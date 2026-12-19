import { FINAL_STAGE } from "../ledger/view.ts";
import type { LedgerEntry } from "../ledger/entries.ts";

const NOON = 12;

/**
 * The night that a moment belongs to, as `YYYY-MM-DD`. A night lasts from noon to noon in local
 * time and has the date of the day on which it starts, so a run over midnight gets one report.
 */
export function nightOf(moment: Date | string): string {
  const local = new Date(moment);
  if (local.getHours() < NOON) local.setDate(local.getDate() - 1);
  const pad = (value: number, length: number): string => String(value).padStart(length, "0");
  return [pad(local.getFullYear(), 4), pad(local.getMonth() + 1, 2), pad(local.getDate(), 2)].join("-");
}

/** The night before a night, both as `YYYY-MM-DD`. */
export function previousNight(night: string): string {
  const day = new Date(`${night}T12:00:00Z`);
  day.setUTCDate(day.getUTCDate() - 1);
  return day.toISOString().slice(0, 10);
}

/** Whether the text is an existing day, written as `YYYY-MM-DD`. */
export function isNight(text: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return false;
  const day = new Date(`${text}T00:00:00Z`);
  return !Number.isNaN(day.getTime()) && day.toISOString().startsWith(text);
}

/** When the audit of a commit ended. */
export interface Finish {
  night: string;
  /** Position in the list of entries. */
  index: number;
}

/**
 * The finished commits, in the order in which they finished. A commit is in the report of that night.
 * After a retry, only the new finish counts.
 */
export function finishedCommits(entries: readonly LedgerEntry[]): Map<string, Finish> {
  const queued = new Set<string>();
  const finished = new Map<string, Finish>();
  entries.forEach((entry, index) => {
    if (entry.type === "queued") queued.add(entry.sha);
    if (entry.type === "retry") finished.delete(entry.sha);
    if (entry.type !== "step") return;
    const [sha = "", stage] = entry.key.split(":");
    const ends = entry.state === "parked" || (entry.state === "done" && stage === FINAL_STAGE);
    if (ends && queued.has(sha) && !finished.has(sha)) finished.set(sha, { night: nightOf(entry.at), index });
  });
  return finished;
}
