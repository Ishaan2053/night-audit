import type { LineRange } from "../git/diff.ts";
import type { FileRanges, SkippedRange } from "./types.ts";

/** Lines of a mutant that a tool would create. */
export interface PlannedMutant extends LineRange {
  file: string;
}

export interface TrimmedRanges {
  files: FileRanges[];
  skipped: SkippedRange[];
  /** Mutants inside the remaining ranges. */
  mutants: number;
}

/**
 * Shortens the ranges until at most `limit` mutants lie completely inside them. Earlier lines
 * go first. Every line that is cut off is in `skipped`.
 */
export function trimToBudget(
  files: readonly FileRanges[],
  planned: readonly PlannedMutant[],
  limit: number,
): TrimmedRanges {
  const trimmed: TrimmedRanges = { files: [], skipped: [], mutants: 0 };
  for (const { path, ranges } of files) {
    const kept: LineRange[] = [];
    for (const { start, end } of ranges) {
      const ends = planned
        .filter((mutant) => mutant.file === path && mutant.start >= start && mutant.end <= end)
        .map((mutant) => mutant.end)
        .sort((a, b) => a - b);
      // The first mutant over the limit ends on this line, so the range has to stop before it.
      const cut = ends[limit - trimmed.mutants] ?? end + 1;
      if (cut > start) kept.push({ start, end: cut - 1 });
      if (cut <= end) trimmed.skipped.push({ file: path, start: cut, end, reason: "budget" });
      trimmed.mutants += ends.filter((line) => line < cut).length;
    }
    if (kept.length > 0) trimmed.files.push({ path, ranges: kept });
  }
  return trimmed;
}
