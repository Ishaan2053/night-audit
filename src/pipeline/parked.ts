import { isCommitStage, type CommitStage } from "../ledger/entries.ts";
import type { LedgerView, ParkedStep } from "../ledger/view.ts";
import { lastFixerResult, shortSha, type Fix } from "./types.ts";

/** A parked commit and the stage at which it starts again. */
export interface RetryCandidate {
  sha: string;
  from: CommitStage;
}

/** Every commit that was ever in the queue. */
export function knownCommits(ledger: LedgerView): string[] {
  return ledger.entries().flatMap((entry) => (entry.type === "queued" ? [entry.sha] : []));
}

export function hasFix(ledger: LedgerView, sha: string, state: Fix["state"]): boolean {
  return lastFixerResult(ledger, sha)?.fixes.some((fix) => fix.state === state) ?? false;
}

/** The Gatekeeper cannot make a fix that the Fixer parked, so then the Fixer has to start again. */
export function candidateOf(ledger: LedgerView, { sha, stage }: ParkedStep): RetryCandidate {
  if (!isCommitStage(stage)) throw new Error(`${shortSha(sha)} is parked at an unknown stage, ${stage}`);
  return { sha, from: stage === "gatekeeper" && hasFix(ledger, sha, "parked") ? "fixer" : stage };
}

/** The commits parked for a machine reason. */
export interface MachineParked {
  /** Those that may go back into the queue, with the step at which each was parked. */
  retryable: (RetryCandidate & { step: ParkedStep })[];
  /** Those with a suspected bug, which a person must judge. */
  suspectedBugs: string[];
}

/** What `nightaudit retry --machine` and the automatic retry at the start of a run choose from. */
export function machineParked(ledger: LedgerView): MachineParked {
  // A batch of the Reporter can be parked too, but is not a commit.
  const commits = new Set(knownCommits(ledger));
  const parked = ledger.parked().filter(({ sha, cause }) => cause === "machine" && commits.has(sha));
  const isBug = (step: ParkedStep): boolean => hasFix(ledger, step.sha, "suspected-bug");
  return {
    retryable: parked.filter((step) => !isBug(step)).map((step) => ({ ...candidateOf(ledger, step), step })),
    suspectedBugs: parked.filter(isBug).map(({ sha }) => sha),
  };
}
