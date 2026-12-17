import { normalizeTestName } from "./node-tests.ts";
import { asArray, asRecord, asText } from "./json.ts";
import type { Mutant, MutantStatus, TestRef } from "./types.ts";

const STATUSES: ReadonlyMap<string, MutantStatus> = new Map([
  ["Killed", "killed"],
  ["Survived", "survived"],
  ["Timeout", "timeout"],
  ["NoCoverage", "no-coverage"],
  ["CompileError", "error"],
  ["RuntimeError", "error"],
  // Stryker stopped before it tested the mutant.
  ["Pending", "error"],
]);

/** Turned off by a comment in the source, so it was not tested on purpose. */
const IGNORED = "Ignored";

function testsById(report: Record<string, unknown>): Map<string, TestRef> {
  const tests = new Map<string, TestRef>();
  for (const [file, value] of Object.entries(asRecord(report["testFiles"]))) {
    for (const test of asArray(asRecord(value)["tests"]).map(asRecord)) {
      tests.set(asText(test["id"]), { file, name: normalizeTestName(asText(test["name"])) });
    }
  }
  return tests;
}

function parseMutant(file: string, mutant: Record<string, unknown>, tests: ReadonlyMap<string, TestRef>): Mutant {
  const status = STATUSES.get(asText(mutant["status"]));
  const line = asRecord(asRecord(mutant["location"])["start"])["line"];
  if (status === undefined || typeof line !== "number") {
    throw new Error(`The StrykerJS report has an unknown kind of mutant in ${file}`);
  }
  return {
    file,
    line,
    mutator: asText(mutant["mutatorName"]),
    status,
    replacement: asText(mutant["replacement"]),
    killedBy: asArray(mutant["killedBy"]).flatMap((id) => tests.get(asText(id)) ?? []),
  };
}

/** Reads the report of Stryker's `json` reporter. */
export function parseStrykerReport(value: unknown): Mutant[] {
  const report = asRecord(value);
  if (!("files" in report)) throw new Error("The StrykerJS report has no files");
  const tests = testsById(report);
  return Object.entries(asRecord(report["files"])).flatMap(([file, result]) =>
    asArray(asRecord(result)["mutants"])
      .map(asRecord)
      .filter((mutant) => mutant["status"] !== IGNORED)
      .map((mutant) => parseMutant(file, mutant, tests)),
  );
}
