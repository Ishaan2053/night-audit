import { join } from "node:path";
import { systemClock, type Clock } from "../clock.ts";
import { CONFIG_FILE, loadConfig, type Env } from "../config/load.ts";
import { lastBeat, MAX_SILENCE_MS, type Beat } from "../heartbeat/beats.ts";
import { duration, localTime } from "../heartbeat/format.ts";
import { openStep } from "../heartbeat/steps.ts";
import { LEDGER_FILE } from "../ledger/ledger.ts";
import { readLedger, type LedgerView, type ParkedStep } from "../ledger/view.ts";
import { shortSha } from "../pipeline/types.ts";
import { createRedactor } from "../report/redact.ts";
import { EXIT_FAILED, EXIT_OK, type CliOutput } from "./output.ts";

const MAX_LISTED = 10;
const MAX_REASON_LENGTH = 200;

export interface StatusOverrides {
  clock?: Clock;
  isAlive?: (pid: number) => boolean;
}

export function isProcessAlive(pid: number): boolean {
  try {
    // Signal 0 only checks.
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // The process exists, but belongs to someone else.
    return error instanceof Error && "code" in error && error.code === "EPERM";
  }
}

function runText(beat: Beat | undefined, now: Date, isAlive: (pid: number) => boolean): string {
  if (beat === undefined) return "none yet";
  const age = duration(now.getTime() - Date.parse(beat.at));
  const last = `last heartbeat ${age} ago, at ${localTime(beat.at)}`;
  if (beat.event === "end") return `not running; ended ${age} ago, at ${localTime(beat.at)}${beat.problem === undefined ? "" : ", with a problem"}`;
  if (!isAlive(beat.pid)) return `not running; it did not end properly, ${last}. The next start continues it.`;
  const pid = `pid ${String(beat.pid)}`;
  if (now.getTime() - Date.parse(beat.at) > MAX_SILENCE_MS) return `no sign of life (${pid}); ${last}`;
  return `running (${pid}); ${last}`;
}

function parkedText({ sha, stage, reason, at, cause }: ParkedStep, redact: (text: string) => string): string {
  const short = redact(reason).replaceAll(/\s+/g, " ").slice(0, MAX_REASON_LENGTH);
  return `  ${shortSha(sha)} ${stage}${cause === "machine" ? " (machine)" : ""}, ${localTime(at)}: ${short}`;
}

function* statusLines(ledger: LedgerView, run: string, redact: (text: string) => string): Generator<string> {
  yield `Run:      ${run}`;
  const step = openStep(ledger.entries());
  yield `Step:     ${step === undefined ? "none" : `${step.label}, started ${localTime(step.startedAt)}`}`;
  const audited = ledger.lastAuditedSha();
  yield `Audited:  ${audited === undefined ? "nothing yet" : `up to ${shortSha(audited)}`}`;
  const queue = ledger.queue();
  yield `Queue:    ${String(queue.length)}`;
  for (const sha of queue.slice(0, MAX_LISTED)) yield `  ${shortSha(sha)}`;
  if (queue.length > MAX_LISTED) yield `  and ${String(queue.length - MAX_LISTED)} more`;
  const parked = ledger.parked();
  yield `Parked:   ${String(parked.length)}`;
  for (const item of parked.slice(-MAX_LISTED).reverse()) yield parkedText(item, redact);
  if (parked.length > MAX_LISTED) yield `  and ${String(parked.length - MAX_LISTED)} older`;
  if (parked.some(({ cause }) => cause === "machine")) {
    yield "  (machine): not the commit's fault. 'nightaudit retry --machine' puts these back in the queue.";
  }
}

/** Shows what the ledger and the heartbeat log say. Changes nothing and takes no lock. */
export function runStatus(cwd: string, env: Env, output: CliOutput, overrides: StatusOverrides = {}): number {
  const { clock = systemClock, isAlive = isProcessAlive } = overrides;
  try {
    const { secrets } = loadConfig(join(cwd, CONFIG_FILE), env);
    const ledger = readLedger(join(cwd, LEDGER_FILE));
    const run = runText(lastBeat(cwd), clock.now(), isAlive);
    const redact = createRedactor(Object.values(secrets) as (string | undefined)[]);
    for (const line of statusLines(ledger, run, redact)) output.out(line);
    return EXIT_OK;
  } catch (error) {
    output.err(`nightaudit status: ${error instanceof Error ? error.message : String(error)}`);
    return EXIT_FAILED;
  }
}
