import { nightOf } from "../report/night.ts";
import { interruptedStart, type Beat } from "./beats.ts";

const HOUR_MS = 3_600_000;

/** The time limit of a run with `--hours`. */
export interface TimeLimit {
  /** As given. After a restart, less than this is left. */
  hours: number;
  end: Date;
  /** Whether the end is that of a run that was killed. */
  isKept: boolean;
}

function after(start: number, hours: number): Date {
  return new Date(start + hours * HOUR_MS);
}

/** The end that a start planned. Older versions did not write it down. */
function endOf({ at, until }: Beat, hours: number): Date {
  const end = new Date(until ?? Number.NaN);
  return Number.isNaN(end.getTime()) ? after(Date.parse(at), hours) : end;
}

/** A limit that starts now. */
export function newLimit(hours: number, now: Date): TimeLimit {
  return { hours, end: after(now.getTime(), hours), isKept: false };
}

/**
 * The limit of a run that starts now. After a kill, the same `hours` keep the end of the killed run,
 * also when it has passed during this night: what that run left is then finished and reported.
 */
export function planLimit(repo: string, hours: number, now: Date): TimeLimit {
  const start = interruptedStart(repo);
  if (start?.hours !== hours) return newLimit(hours, now);
  const end = endOf(start, hours);
  const isCurrent = end > now || nightOf(end) === nightOf(now);
  return isCurrent ? { hours, end, isKept: true } : newLimit(hours, now);
}
