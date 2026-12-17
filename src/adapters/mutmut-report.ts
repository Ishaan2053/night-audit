import type { PlannedMutant } from "./budget.ts";
import { asArray, asRecord, asText } from "./json.ts";
import type { Mutant, MutantStatus } from "./types.ts";

/** A mutant that mutmut will create, from `scripts/py_list_mutants.py`. */
export interface ListedMutant extends PlannedMutant {
  /** mutmut's name for the function: `pkg.mod.x_func` or `pkg.mod.xǁClassǁmethod`. */
  function: string;
  /** The name of the function with `__mutmut_<number>`. */
  name: string;
  replacement: string;
}

export function parseListedMutants(value: unknown): ListedMutant[] {
  return asArray(value)
    .map(asRecord)
    .map((mutant) => ({
      file: asText(mutant["file"]),
      function: asText(mutant["function"]),
      name: asText(mutant["name"]),
      start: Number(mutant["start"]),
      end: Number(mutant["end"]),
      replacement: asText(mutant["replacement"]),
    }));
}

/**
 * Exit codes of the pytest run for one mutant, as in `status_by_exit_code` in mutmut's `stats.py`.
 * All others, such as crashes and mutants that were not tested, are errors.
 */
const STATUSES: ReadonlyMap<unknown, MutantStatus> = new Map<unknown, MutantStatus>([
  [0, "survived"],
  [1, "killed"],
  // An internal error of pytest, which the unchanged code did not cause.
  [3, "killed"],
  [5, "no-coverage"],
  [33, "no-coverage"],
  [36, "timeout"],
  // SIGXCPU, as a signal and as an exit code of a shell.
  [-24, "timeout"],
  [24, "timeout"],
  [152, "timeout"],
  [255, "timeout"],
]);

/** Looks up the mutants of one file in its `.meta` file, where mutmut keeps the results as JSON. */
export function parseMeta(meta: unknown, mutants: readonly ListedMutant[]): Mutant[] {
  const { exit_code_by_key: codes } = asRecord(meta);
  if (codes === undefined) throw new Error("The mutmut results have no exit codes");
  const codeByName = asRecord(codes);
  return mutants.map(({ file, start, name, replacement }) => ({
    file,
    line: start,
    mutator: name,
    status: STATUSES.get(codeByName[name]) ?? "error",
    replacement,
    killedBy: [],
  }));
}
