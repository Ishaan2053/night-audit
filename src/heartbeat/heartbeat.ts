import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join, posix } from "node:path";
import type { Clock } from "../clock.ts";
import type { LedgerView } from "../ledger/view.ts";
import { nightOf } from "../report/night.ts";
import { appendBeat, lastBeat, readBeats, type Beat } from "./beats.ts";
import type { AwakeState } from "./keep-awake.ts";
import { hasCleaned, type LeftoverReport } from "./leftovers.ts";
import type { TimeLimit } from "./planned-end.ts";
import { renderRunLog } from "./run-log.ts";
import { openStep } from "./steps.ts";

const BEAT_MS = 60_000;

export interface HeartbeatOptions {
  /** The audited repository. */
  repo: string;
  /** `report.markdownDir` */
  markdownDir: string;
  ledger: LedgerView;
  clock: Clock;
  log: (line: string) => void;
  redact: (text: string) => string;
  /** Undefined when the run ends with the queue. */
  limit: TimeLimit | undefined;
  /** What was cleaned up after the run before. */
  cleaned?: LeftoverReport | undefined;
  /** How the machine is kept awake during a run with a time limit. */
  awake?: AwakeState | undefined;
  /** What made the run, from `formatProvenance`. The last line of the run log. */
  provenance?: string | undefined;
}

/** Relative to the repository. */
export function runLogPath(markdownDir: string, night: string): string {
  return posix.join(markdownDir, `runlog-${night}.md`);
}

function writeRunLog({ repo, markdownDir, ledger, redact, provenance }: HeartbeatOptions, night: string): void {
  const file = join(repo, runLogPath(markdownDir, night));
  const entries = ledger.entries();
  const text = renderRunLog({ night, beats: readBeats(repo, night), previous: lastBeat(repo, night), entries, redact, provenance });
  mkdirSync(dirname(file), { recursive: true });
  // Write then rename: a kill during the write leaves the previous log whole.
  writeFileSync(`${file}.tmp`, text);
  renameSync(`${file}.tmp`, file);
}

function record(options: HeartbeatOptions, event: Pick<Beat, "event" | "hours" | "until" | "isEndKept" | "cleaned" | "awake" | "problem">): void {
  const { repo, ledger, clock, log } = options;
  try {
    const at = clock.now().toISOString();
    const doing = openStep(ledger.entries())?.label ?? null;
    appendBeat(repo, { at, pid: process.pid, ...event, doing, queue: ledger.queue().length, parked: ledger.parked().length });
    writeRunLog(options, nightOf(at));
  } catch (error) {
    // The audit is worth more than its log. What is missing shows up as a gap.
    log(`could not write the heartbeat: ${error instanceof Error ? error.message : String(error)}`);
  }
}

function limitFields({ hours, end, isKept }: TimeLimit): Pick<Beat, "hours" | "until" | "isEndKept"> {
  return { hours, until: end.toISOString(), ...(isKept && { isEndKept: true }) };
}

/** Does the work with a heartbeat: a line per minute in the log, and the run log rebuilt from it. */
export async function withHeartbeat<T>(options: HeartbeatOptions, work: () => Promise<T>): Promise<T> {
  const { clock, limit, redact, cleaned, awake } = options;
  const cleanedFields = cleaned !== undefined && hasCleaned(cleaned) ? { cleaned } : {};
  const awakeFields = limit !== undefined && awake !== undefined ? { awake } : {};
  record(options, { event: "start", ...(limit !== undefined && limitFields(limit)), ...cleanedFields, ...awakeFields });
  const stop = clock.every(BEAT_MS, () => {
    record(options, { event: "beat" });
  });
  try {
    const result = await work();
    stop();
    record(options, { event: "end" });
    return result;
  } catch (error) {
    stop();
    record(options, { event: "end", problem: redact(error instanceof Error ? error.message : String(error)) });
    throw error;
  }
}
