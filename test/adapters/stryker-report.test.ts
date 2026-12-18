import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseStrykerReport } from "../../src/adapters/stryker-report.ts";

/** Written by StrykerJS 10.1.1 for the ts-sample fixture, without its settings. */
const RECORDED = join(import.meta.dirname, "../fixtures/stryker/ts-sample.json");

function report(status: string): unknown {
  const mutant = { mutatorName: "M", status, location: { start: { line: 3, column: 1 } } };
  return { files: { "a.ts": { mutants: [mutant] } } };
}

describe("parseStrykerReport", () => {
  it("reads a recorded report", () => {
    const mutants = parseStrykerReport(JSON.parse(readFileSync(RECORDED, "utf8")));
    expect(mutants.filter(({ status }) => status === "survived")).toEqual([
      {
        file: "src/price.ts",
        line: 8,
        mutator: "EqualityOperator",
        status: "survived",
        replacement: "total > 50",
        killedBy: [],
      },
    ]);
    expect(mutants).toContainEqual({
      file: "src/price.ts",
      line: 3,
      mutator: "ArithmeticOperator",
      status: "killed",
      replacement: "price / percent",
      killedBy: [{ file: "test/price.test.ts", name: "applies the discount" }],
    });
  });

  it.each([
    ["Killed", "killed"],
    ["Survived", "survived"],
    ["Timeout", "timeout"],
    ["NoCoverage", "no-coverage"],
    ["CompileError", "error"],
    ["RuntimeError", "error"],
    ["Pending", "error"],
  ])("%s -> %s", (status, expected) => {
    expect(parseStrykerReport(report(status))).toEqual([
      { file: "a.ts", line: 3, mutator: "M", status: expected, replacement: "", killedBy: [] },
    ]);
  });

  it("names no test when the runner names a test by its file", () => {
    const mutant = { mutatorName: "M", status: "Killed", killedBy: ["1", "2"], location: { start: { line: 3 } } };
    const tests = [
      { id: "1", name: "test/a.test.mjs" },
      { id: "2", name: "test/a.test.mjs adds" },
    ];
    const report = { files: { "a.js": { mutants: [mutant] } }, testFiles: { "test/a.test.mjs": { tests } } };
    expect(parseStrykerReport(report)[0]?.killedBy).toEqual([
      { file: "test/a.test.mjs", name: "" },
      { file: "test/a.test.mjs", name: "test/a.test.mjs adds" },
    ]);
  });

  it("leaves out mutants that the source turns off", () => {
    expect(parseStrykerReport(report("Ignored"))).toEqual([]);
  });

  it("rejects what it does not know", () => {
    expect(() => parseStrykerReport(report("New"))).toThrow("unknown kind of mutant in a.ts");
    expect(() => parseStrykerReport([])).toThrow("no files");
  });
});
