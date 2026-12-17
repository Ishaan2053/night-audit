import { appendFileSync, existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { asRecord } from "../adapters/json.ts";
import { nightOf } from "../report/night.ts";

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

/** The last beat of all nights, or of those before the given one. */
export function lastBeat(repo: string, before?: string): Beat | undefined {
  const dir = join(repo, LOG_DIR);
  if (!existsSync(dir)) return undefined;
  const nights = readdirSync(dir)
    .filter((name) => LOG_FILE.test(name))
    .map((name) => name.slice("run-".length, -".log".length))
    .filter((night) => before === undefined || night < before)
    .sort((a, b) => b.localeCompare(a));
  for (const night of nights) {
    const last = readBeats(repo, night).at(-1);
    if (last !== undefined) return last;
  }
  return undefined;
}

/** Adds a line to the log of the night, after ending a line that was cut short. */
export function appendBeat(repo: string, beat: Beat): void {
  const path = logPath(repo, nightOf(beat.at));
  const isCut = existsSync(path) && !/(?:^|\n)$/.test(readFileSync(path, "utf8"));
  appendFileSync(path, `${isCut ? "\n" : ""}${JSON.stringify(beat)}\n`);
}
