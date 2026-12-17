import { describe, expect, it } from "vitest";
import { trimToBudget } from "../../src/adapters/budget.ts";

const mutant = (file: string, start: number, end = start) => ({ file, start, end });

describe("trimToBudget", () => {
  const files = [
    { path: "a.ts", ranges: [{ start: 1, end: 5 }, { start: 10, end: 12 }] },
    { path: "b.ts", ranges: [{ start: 1, end: 2 }] },
  ];
  // The second one spans lines 2 to 4, and the last one reaches outside its range.
  const planned = [mutant("a.ts", 2), mutant("a.ts", 2, 4), mutant("a.ts", 11), mutant("b.ts", 1), mutant("b.ts", 2, 3)];

  it("keeps everything within the budget", () => {
    expect(trimToBudget(files, planned, 4)).toEqual({ files, skipped: [], mutants: 4 });
  });

  it("cuts a range before the first mutant over the budget", () => {
    expect(trimToBudget(files, planned, 1)).toEqual({
      files: [{ path: "a.ts", ranges: [{ start: 1, end: 3 }, { start: 10, end: 10 }] }],
      skipped: [
        { file: "a.ts", start: 4, end: 5, reason: "budget" },
        { file: "a.ts", start: 11, end: 12, reason: "budget" },
        { file: "b.ts", start: 1, end: 2, reason: "budget" },
      ],
      mutants: 1,
    });
  });

  it("does not exceed the budget when one line has too many mutants", () => {
    const line = [{ path: "a.ts", ranges: [{ start: 3, end: 3 }] }];
    expect(trimToBudget(line, [mutant("a.ts", 3), mutant("a.ts", 3)], 1)).toEqual({
      files: [],
      skipped: [{ file: "a.ts", start: 3, end: 3, reason: "budget" }],
      mutants: 0,
    });
  });
});
