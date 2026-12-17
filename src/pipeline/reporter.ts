import type { LedgerView } from "../ledger/view.ts";

/** What became of the commits of one batch. A type alias, so that the ledger can store it. */
export type BatchSummary = { commits: number; parked: number; merged: number };

/** Adds up a batch from the ledger. The full report is built from the same ledger. */
export function summarize(ledger: LedgerView, shas: readonly string[]): BatchSummary {
  const inBatch = new Set(shas);
  const merges = ledger.entries().filter(
    (entry) =>
      entry.type === "effect" &&
      entry.state === "done" &&
      entry.key.endsWith(":merge") &&
      inBatch.has(entry.key.slice(0, entry.key.indexOf(":"))),
  );
  return {
    commits: shas.length,
    parked: ledger.parked().filter(({ sha }) => inBatch.has(sha)).length,
    merged: merges.length,
  };
}
