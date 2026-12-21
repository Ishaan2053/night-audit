import { existsSync, readdirSync, readFileSync } from "node:fs";
import { cp, rm, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { CommandError, runCommand } from "../git/command.ts";
import { trimToBudget } from "./budget.ts";
import { asArray, asRecord, readReport } from "./json.ts";
import { parseListedMutants, parseMeta, type ListedMutant } from "./mutmut-report.ts";
import { helperPath, venvProgram, venvPython } from "./python-env.ts";
import type { FileRanges, MutationBudget, MutationResult } from "./types.ts";

/** `scripts/py_list_mutants.py` uses mutmut's internals, so check it when this changes. */
export const MUTMUT_VERSION = "3.10.0";

const MUTANTS_DIR = "mutants";
/** Enough of mutmut's output to see why it failed. */
const LOG_TAIL = 2000;
/** mutmut gives up when no test runs any function in the files that it mutated. */
const UNTESTED = "could not find any test case for any mutant";
/**
 * With `ids=str`, pytest escapes non-ASCII test ids again at every collection in the same process.
 * mutmut collects several times in one process, so it would not find the tests that it selected, and
 * every mutant would end as an error. Without escaping, the ids stay the same.
 */
const STABLE_TEST_IDS = "disable_test_id_escaping_and_forfeit_all_rights_to_community_support=true";

export interface MutmutRun {
  repo: string;
  /** Top-level directories with code, or `.` for modules in the root. */
  sourceDirs: readonly string[];
  /** An empty directory outside the repository for the copy that mutmut works in. */
  workDir: string;
  workers: number;
  env: NodeJS.ProcessEnv;
}

interface Settings {
  isolation: "fork" | "forkserver";
  /** Mutate every file instead of only the changed ones. */
  everything: boolean;
}

function groupBy<T>(items: readonly T[], keyOf: (item: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const item of items) groups.set(keyOf(item), [...(groups.get(keyOf(item)) ?? []), item]);
  return groups;
}

function isCopied(path: string, repo: string): boolean {
  if ([".git", ".nightaudit", "node_modules", "__pycache__"].includes(basename(path))) return false;
  return path !== join(repo, MUTANTS_DIR) && !existsSync(join(path, "pyvenv.cfg"));
}

/** mutmut reads its settings from the repository and writes next to them, so it gets a copy. */
async function copyRepo(repo: string, target: string): Promise<void> {
  await cp(repo, target, { recursive: true, verbatimSymlinks: true, filter: (path) => isCopied(path, repo) });
}

/** Removes the repository's own `[tool.mutmut]` table: a second one would be an error. */
function withoutMutmutTable(toml: string): string {
  let inTable = false;
  const kept = toml.split("\n").filter((line) => {
    const header = /^\s*\[\[?\s*([\w-][^[\]]*)\]/.exec(line)?.[1];
    if (header !== undefined) inTable = /^tool\.mutmut\b/.test(header.replaceAll(/\s/g, ""));
    return !inTable;
  });
  return kept.join("\n");
}

/** Top-level entries that mutmut imports code from. The entries of the changed files are always in it. */
function sourcePaths(copy: string, sourceDirs: readonly string[], files: readonly FileRanges[]): string[] {
  const modules = sourceDirs.includes(".")
    ? readdirSync(copy).filter((name) => name.endsWith(".py") && !/^(?:test.*|conftest|setup)\.py$/.test(name))
    : [];
  const changed = files.map(({ path }) => path.split("/")[0] ?? path);
  return [...new Set([...sourceDirs.filter((dir) => dir !== "."), ...modules, ...changed])];
}

/** The repository's `pyproject.toml` with our settings for mutmut. JSON strings and lists are valid TOML. */
export function mutmutConfig(
  pyproject: string,
  paths: { sources: readonly string[]; others: readonly string[]; changed: readonly string[] },
  { isolation, everything }: Settings,
): string {
  const settings = {
    source_paths: paths.sources,
    // By default only the tests and a few known files are there. Tests also read others.
    also_copy: paths.others,
    // Glob characters become classes of one character.
    ...(everything ? {} : { only_mutate: paths.changed.map((path) => path.replace(/[*?[]/g, "[$&]")) }),
    process_isolation: isolation,
    pytest_add_cli_args: ["--no-cov", "-p", "no:cacheprovider", "-o", STABLE_TEST_IDS],
  };
  const lines = Object.entries(settings).map(([key, value]) => `${key} = ${JSON.stringify(value)}`);
  return `${withoutMutmutTable(pyproject)}\n[tool.mutmut]\n${lines.join("\n")}\n`;
}

/**
 * Names for the command line: a pattern for a function when all its mutants are selected, single
 * mutants otherwise. `x_func*` would also match `x_func2`.
 */
export function mutantPatterns(listed: readonly ListedMutant[], selected: readonly ListedMutant[]): string[] {
  return [...groupBy(selected, (mutant) => mutant.function)].flatMap(([name, mutants]) => {
    const all = listed.filter((mutant) => mutant.function === name).length;
    return mutants.length === all ? [`${name}__mutmut_*`] : mutants.map((mutant) => mutant.name);
  });
}

/** What a failed program printed. Spinners overwrite their line, so only its last state counts. */
function describe(error: CommandError): string {
  const lines = error.stdout.split("\n").map((line) => line.trimEnd().split("\r").at(-1) ?? "");
  return `${error.message}\n${lines.join("\n").slice(-LOG_TAIL)}`.trim();
}

class MutmutSession {
  readonly #run: MutmutRun;
  readonly #files: readonly FileRanges[];
  readonly #copy: string;
  readonly #timeoutMs: number;
  readonly #deadline: number;

  constructor(run: MutmutRun, files: readonly FileRanges[], timeoutMs: number) {
    this.#run = run;
    this.#files = files;
    this.#copy = join(run.workDir, "repo");
    this.#timeoutMs = timeoutMs;
    // The monotonic clock, as the child process timeouts use: the wall clock can be set back meanwhile.
    this.#deadline = performance.now() + timeoutMs;
  }

  get timedOut(): boolean {
    return performance.now() >= this.#deadline;
  }

  /** Whether the error is a command failure that leaves time to go on; otherwise it ends the session. */
  isRecoverable(error: unknown): error is CommandError {
    return error instanceof CommandError && !error.timedOut && !this.timedOut;
  }

  async prepare(): Promise<void> {
    await copyRepo(this.#run.repo, this.#copy);
    await this.#configure({ isolation: "fork", everything: false });
  }

  async #configure(settings: Settings): Promise<void> {
    const original = join(this.#run.repo, "pyproject.toml");
    const sources = sourcePaths(this.#copy, this.#run.sourceDirs, this.#files);
    const others = readdirSync(this.#copy).filter((name) => !sources.includes(name) && name !== MUTANTS_DIR);
    const changed = this.#files.map(({ path }) => path);
    const pyproject = existsSync(original) ? readFileSync(original, "utf8") : "";
    await writeFile(join(this.#copy, "pyproject.toml"), mutmutConfig(pyproject, { sources, others, changed }, settings));
  }

  /** The error of a step when the time is up: the step's own timeout, or a new one. */
  #timeUp(label: string, cause?: unknown): CommandError {
    if (cause instanceof CommandError && cause.timedOut) return cause;
    return new CommandError(label, `timed out after ${String(this.#timeoutMs)} ms`, "", "", true);
  }

  /**
   * Runs a step within the time that is left. Whichever step uses up the time, it fails as timed out: also
   * when the time was up before it started, or when it ended late, for example because its timer fired late.
   */
  async #python(label: string, args: readonly string[]): Promise<string> {
    const { repo, env } = this.#run;
    const left = this.#deadline - performance.now();
    if (left <= 0) throw this.#timeUp(label);
    let stdout: string;
    try {
      stdout = await runCommand(venvPython(repo), args, { label, timeoutMs: Math.ceil(left), cwd: this.#copy, env });
    } catch (error) {
      throw this.timedOut ? this.#timeUp(label, error) : error;
    }
    if (this.timedOut) throw this.#timeUp(label);
    return stdout;
  }

  async #helper(name: string, input: unknown): Promise<unknown> {
    const inputFile = join(this.#run.workDir, "input.json");
    await writeFile(inputFile, JSON.stringify(input));
    return JSON.parse(await this.#python(name, [helperPath(name), inputFile]));
  }

  /** The mutants in the functions that the changed lines belong to. */
  async list(): Promise<ListedMutant[]> {
    const functions = await this.#helper("py_changed_functions.py", this.#files);
    const isEmpty = asArray(functions).every((file) => asArray(asRecord(file)["functions"]).length === 0);
    return isEmpty ? [] : parseListedMutants(await this.#helper("py_list_mutants.py", functions));
  }

  async #attempt(patterns: readonly string[], settings: Settings): Promise<CommandError | undefined> {
    await rm(join(this.#copy, MUTANTS_DIR), { recursive: true, force: true, maxRetries: 3 });
    await this.#configure(settings);
    const { repo, workers } = this.#run;
    try {
      const command = [venvProgram(repo, "mutmut"), "run", "--max-children", String(workers), ...patterns];
      await this.#python("mutmut", command);
      return undefined;
    } catch (error) {
      if (!this.isRecoverable(error)) throw error;
      return error;
    }
  }

  /** Returns why mutmut cannot test this repository, or undefined when it did. */
  async test(patterns: readonly string[]): Promise<string | undefined> {
    const settings: Settings = { isolation: "fork", everything: false };
    for (;;) {
      const error = await this.#attempt(patterns, settings);
      if (error === undefined) return undefined;
      if (!settings.everything && error.stdout.includes(UNTESTED)) {
        // Either the changed files have no tests, or mutmut cannot see which code the tests run.
        // With the other files mutated too, it fails again only in the second case.
        settings.everything = true;
      } else if (settings.isolation === "fork") {
        settings.isolation = "forkserver";
      } else {
        return `mutmut failed, also with process_isolation = "forkserver": ${describe(error)}`;
      }
    }
  }

  results(selected: readonly ListedMutant[]): MutationResult["mutants"] {
    return [...groupBy(selected, ({ file }) => file)].flatMap(([file, mutants]) =>
      parseMeta(readReport(join(this.#copy, MUTANTS_DIR, `${file}.meta`)), mutants),
    );
  }
}

/** Tests the mutants in the given lines, as many as the budget allows. */
export async function runMutmut(
  run: MutmutRun,
  files: readonly FileRanges[],
  budget: MutationBudget,
): Promise<MutationResult> {
  const session = new MutmutSession(run, files, budget.timeoutMs);
  await session.prepare();
  let listed: ListedMutant[];
  try {
    listed = await session.list();
  } catch (error) {
    if (!session.isRecoverable(error)) throw error;
    return { status: "unsupported", reason: describe(error), mutants: [], skipped: [] };
  }

  const { files: kept, skipped } = trimToBudget(files, listed, budget.mutants);
  const selected = listed.filter(({ file, start, end }) =>
    kept.some(({ path, ranges }) => path === file && ranges.some((range) => start >= range.start && end <= range.end)),
  );
  if (selected.length === 0) return { status: "tested", mutants: [], skipped };

  const reason = await session.test(mutantPatterns(listed, selected));
  if (reason !== undefined) return { status: "unsupported", reason, mutants: [], skipped: [] };
  return { status: "tested", mutants: session.results(selected), skipped };
}
