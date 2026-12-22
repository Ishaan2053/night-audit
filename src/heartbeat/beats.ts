import { appendFileSync, existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { asRecord } from "../adapters/json.ts";
import { nightOf } from "../report/night.ts";
import type { AwakeState } from "./keep-awake.ts";
import type { LeftoverReport } from "./leftovers.ts";

/** Relative to the audited repository. */
const LOG_DIR = ".nightaudit";
const LOG_FILE = /^run-\d{4}-\d{2}-\d{2}\.log$/;

/** Without a beat for longer than this, the process was dead, stuck, or the computer slept. */
export const MAX_SILENCE_MS = 3 * 60_000;

/** One line of the heartbeat log. */
export interface Beat {
  /** ISO 8601, UTC. */
  at: string;
  pid: number;
  /** `end` is missing after a kill. */
  event: "start" | "beat" | "end";
  /** The step in progress, such as `abc1234 fixer`, or null while waiting for commits. */
  doing: string | null;
  queue: number;
  parked: number;
  /** Of a start: the time limit, when there is one. */
  hours?: number;
  /** Of a start with a time limit: the planned end, ISO 8601, UTC. Older versions did not write it. */
  until?: string;
  /** Of a start: the planned end is that of the run before, which was killed. */
  isEndKept?: boolean;
  /** Of a start: what was left of the run before and was cleaned up. Missing when nothing was. */
  cleaned?: LeftoverReport;
  /** Of a start with a time limit: how the machine is kept awake, `none` when nothing could, `off` by the config. */
  awake?: AwakeState;
  /** Of an end: why the run failed. */
  problem?: string;
}

function parseBeat(line: string): Beat[] {
  try {
    const beat = asRecord(JSON.parse(line));
    const isBeat = ["start", "beat", "end"].includes(String(beat["event"])) && !Number.isNaN(Date.parse(String(beat["at"])));
    // Only `appendBeat` writes this format.
    return isBeat ? [beat as unknown as Beat] : [];
  } catch {
    // A kill or a power cut can leave half a line.
    return [];
  }
}

function logPath(repo: string, night: string): string {
  return join(repo, LOG_DIR, `run-${night}.log`);
}

/** The beats of one night, oldest first. */
export function readBeats(repo: string, night: string): Beat[] {
  const path = logPath(repo, night);
  return existsSync(path) ? readFileSync(path, "utf8").split("\n").flatMap(parseBeat) : [];
}

/** The nights that have a log, newest first. */
function loggedNights(repo: string): string[] {
  const dir = join(repo, LOG_DIR);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((name) => LOG_FILE.test(name))
    .map((name) => name.slice("run-".length, -".log".length))
    .sort((a, b) => b.localeCompare(a));
}

/** The last beat of all nights, or of those before the given one. */
export function lastBeat(repo: string, before?: string): Beat | undefined {
  for (const night of loggedNights(repo)) {
    if (before !== undefined && night >= before) continue;
    const last = readBeats(repo, night).at(-1);
    if (last !== undefined) return last;
  }
  return undefined;
}

/** The start of the last run, also in the log of an earlier night, if that run has no end. */
export function interruptedStart(repo: string): Beat | undefined {
  for (const night of loggedNights(repo)) {
    const last = readBeats(repo, night).findLast(({ event }) => event !== "beat");
    if (last !== undefined) return last.event === "start" ? last : undefined;
  }
  return undefined;
}

/** Whether a run started although the one before it has no end, as after a kill. */
export function isRestart({ event }: Beat, before: Beat | undefined): before is Beat {
  return event === "start" && before !== undefined && before.event !== "end";
}

/** A run that was killed and continued. Both times are ISO 8601, UTC. */
export interface Restart {
  /** The last beat before the kill. */
  lastSign: string;
  startedAt: string;
}

/** The restarts among the beats of a night, oldest first. `previous` is the last beat of an earlier night. */
export function restartsOf(beats: readonly Beat[], previous?: Beat): Restart[] {
  return beats.flatMap((beat, index) => {
    const before = index === 0 ? previous : beats[index - 1];
    return isRestart(beat, before) ? [{ lastSign: before.at, startedAt: beat.at }] : [];
  });
}

/** Adds a line to the log of the night, after ending a line that was cut short. */
export function appendBeat(repo: string, beat: Beat): void {
  const path = logPath(repo, nightOf(beat.at));
  const isCut = existsSync(path) && !/(?:^|\n)$/.test(readFileSync(path, "utf8"));
  appendFileSync(path, `${isCut ? "\n" : ""}${JSON.stringify(beat)}\n`);
}
