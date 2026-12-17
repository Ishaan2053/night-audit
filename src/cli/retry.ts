import { existsSync } from "node:fs";
import { join } from "node:path";
import { systemClock, type Clock } from "../clock.ts";
import { isCommitStage, type CommitStage } from "../ledger/entries.ts";
import { LEDGER_FILE, openLedger, type Ledger } from "../ledger/ledger.ts";
import type { LedgerView, ParkedStep } from "../ledger/view.ts";
import { lastFixerResult, shortSha, type Fix } from "../pipeline/types.ts";
import { EXIT_FAILED, EXIT_OK, EXIT_USAGE, type CliOutput } from "./output.ts";
import type { CliOptions } from "./parser.ts";

const MIN_PREFIX = 7;

export interface RetryRequest {
  /** The first characters of a commit SHA. */
  argument?: string | undefined;
  options: CliOptions;
}

/** A parked commit and the stage at which it starts again. */
interface Candidate {
  sha: string;
  from: CommitStage;
}

/** Every commit that was ever in the queue. */
function knownCommits(ledger: LedgerView): string[] {
  return ledger.entries().flatMap((entry) => (entry.type === "queued" ? [entry.sha] : []));
}

function findCommit(ledger: LedgerView, prefix: string): string {
  const [sha, ...others] = knownCommits(ledger).filter((candidate) => candidate.startsWith(prefix));
  if (sha === undefined) throw new Error(`no audited commit starts with ${prefix}`);
  if (others.length > 0) throw new Error(`${String(others.length + 1)} commits start with ${prefix}; give more characters`);
  return sha;
}

function hasFix(ledger: LedgerView, sha: string, state: Fix["state"]): boolean {
  return lastFixerResult(ledger, sha)?.fixes.some((fix) => fix.state === state) ?? false;
}

/** The Gatekeeper cannot make a fix that the Fixer parked, so then the Fixer has to start again. */
function candidateOf(ledger: LedgerView, { sha, stage }: ParkedStep): Candidate {
  if (!isCommitStage(stage)) throw new Error(`${shortSha(sha)} is parked at an unknown stage, ${stage}`);
  return { sha, from: stage === "gatekeeper" && hasFix(ledger, sha, "parked") ? "fixer" : stage };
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
  // A batch of the Reporter can be parked too, but is not a commit.
  const commits = new Set(knownCommits(ledger));
  const parked = ledger.parked().filter(({ sha, cause }) => cause === "machine" && commits.has(sha));
  return parked.flatMap((step) => {
    if (!hasFix(ledger, step.sha, "suspected-bug")) return [candidateOf(ledger, step)];
    output.out(`${shortSha(step.sha)}: skipped, it has a suspected bug, which a person must judge`);
    return [];
  });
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
