import { existsSync } from "node:fs";
import { join } from "node:path";
import { systemClock, type Clock } from "../clock.ts";
import { LEDGER_FILE, openLedger, type Ledger } from "../ledger/ledger.ts";
import type { LedgerView } from "../ledger/view.ts";
import { candidateOf, hasFix, knownCommits, machineParked, type RetryCandidate as Candidate } from "../pipeline/parked.ts";
import { shortSha } from "../pipeline/types.ts";
import { EXIT_FAILED, EXIT_OK, EXIT_USAGE, type CliOutput } from "./output.ts";
import type { CliOptions } from "./parser.ts";

const MIN_PREFIX = 7;

export interface RetryRequest {
  /** The first characters of a commit SHA. */
  argument?: string | undefined;
  options: CliOptions;
}

function findCommit(ledger: LedgerView, prefix: string): string {
  const [sha, ...others] = knownCommits(ledger).filter((candidate) => candidate.startsWith(prefix));
  if (sha === undefined) throw new Error(`no audited commit starts with ${prefix}`);
  if (others.length > 0) throw new Error(`${String(others.length + 1)} commits start with ${prefix}; give more characters`);
  return sha;
}

function chooseCommit(ledger: LedgerView, prefix: string): Candidate[] {
  const sha = findCommit(ledger, prefix);
  const parked = ledger.parked().find((step) => step.sha === sha);
  if (parked === undefined) {
    const state = ledger.queue().includes(sha) ? "still in the queue" : "finished";
    throw new Error(`${shortSha(sha)} is not parked: it is ${state}`);
  }
  if (hasFix(ledger, sha, "suspected-bug")) {
    throw new Error(`${shortSha(sha)} has a suspected bug, which a person must judge. See its pull request or the report.`);
  }
  return [candidateOf(ledger, parked)];
}

function chooseMachineFailures(ledger: LedgerView, output: CliOutput): Candidate[] {
  const { retryable, suspectedBugs } = machineParked(ledger);
  for (const sha of suspectedBugs) output.out(`${shortSha(sha)}: skipped, it has a suspected bug, which a person must judge`);
  return retryable.map(({ sha, from }) => ({ sha, from }));
}

function putBack(ledger: Ledger, candidates: readonly Candidate[], output: CliOutput): void {
  for (const { sha, from } of candidates) {
    ledger.retry(sha, from);
    output.out(`${shortSha(sha)}: back in the queue, starts again at the ${from} stage`);
  }
  output.out(candidates.length === 0 ? "nothing to retry: no other commit was parked because of the machine" : "The next 'nightaudit run' does the work.");
}

/** Explains what is wrong with the arguments. */
function usageProblem(prefix: string | undefined, isMachine: boolean): string | undefined {
  if ((prefix !== undefined) === isMachine) return "give either a commit SHA or --machine";
  if (prefix !== undefined && prefix.length < MIN_PREFIX) return `give at least ${String(MIN_PREFIX)} characters of the SHA; got "${prefix}"`;
  return undefined;
}

/** Puts parked commits back into the queue. Audits nothing itself. */
export function runRetry(cwd: string, { argument, options }: RetryRequest, output: CliOutput, clock: Clock = systemClock): number {
  const prefix = argument?.toLowerCase();
  const problem = usageProblem(prefix, options["machine"] === true);
  if (problem !== undefined) {
    output.err(`nightaudit retry: ${problem}`);
    return EXIT_USAGE;
  }
  try {
    const path = join(cwd, LEDGER_FILE);
    // Opening it would create it.
    if (!existsSync(path)) throw new Error(`${LEDGER_FILE} is missing; start with 'nightaudit run'`);
    const ledger = openLedger(path, { now: () => clock.now() });
    try {
      putBack(ledger, prefix === undefined ? chooseMachineFailures(ledger, output) : chooseCommit(ledger, prefix), output);
    } finally {
      ledger.close();
    }
    return EXIT_OK;
  } catch (error) {
    // Also a `LedgerLockedError`: unlike a second run, nobody else does this work.
    output.err(`nightaudit retry: ${error instanceof Error ? error.message : String(error)}`);
    return EXIT_FAILED;
  }
}
