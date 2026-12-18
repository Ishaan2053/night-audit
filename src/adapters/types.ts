import type { LineRange, TestPaths } from "../git/diff.ts";
import type { FuzzLibrary } from "./fuzz.ts";

export type MutantStatus = "killed" | "survived" | "timeout" | "no-coverage" | "error";

/** Names a test the same way in a test run, a baseline and a mutation report. */
export interface TestRef {
  /** Relative to the repository. */
  file: string;
  /** The names of the enclosing blocks and the test, separated by spaces. */
  name: string;
}

export interface Mutant {
  /** Relative to the repository. */
  file: string;
  /** First line of the mutated code, counted from 1. */
  line: number;
  /** Kind of mutation. mutmut does not tell, so for Python it is mutmut's name for the mutant. */
  mutator: string;
  status: MutantStatus;
  /** The code that replaced the original. For Python these are the whole changed lines. */
  replacement: string;
  /** Tests that failed because of the mutant. Tools stop at the first one. Empty for Python: mutmut does not tell. */
  killedBy: TestRef[];
}

/** Changed lines of one file. A `ChangedFile` from the git layer is one. */
export interface FileRanges {
  path: string;
  ranges: LineRange[];
}

export interface MutationBudget {
  /** Most mutants to test: `budgets.mutantsPerCommit`. */
  mutants: number;
  timeoutMs: number;
}

/** Changed lines that were not mutated. */
export interface SkippedRange extends LineRange {
  file: string;
  reason: "budget";
}

/**
 * `unsupported` means that the tool cannot test this repository, so nothing is known about the
 * changed lines: `mutants` is empty, and that does not mean that the tests are good.
 */
export type MutationResult = {
  mutants: Mutant[];
  skipped: SkippedRange[];
} & ({ status: "tested" } | { status: "unsupported"; reason: string });

export interface TestCase extends TestRef {
  status: "passed" | "failed" | "skipped";
  /** Output of a failed test. */
  failure?: string;
}

export interface TestRun {
  /** The runner reported success. It can fail without a failed test, such as when there are none. */
  passed: boolean;
  /** A file that failed to load is one failed test with an empty name. */
  tests: TestCase[];
}

export interface Baseline {
  /** Tests that did not have the same outcome in every run. */
  flaky: TestRef[];
  /** Tests that failed in every run. */
  failing: TestRef[];
}

/** Runs the tools of one language in one checkout. */
export interface RepoAdapter extends TestPaths {
  /** Installs the dependencies of the repository. Its tracked files do not change. */
  install(): Promise<void>;
  /** Failed tests are a result. It throws when the runner did not produce one. */
  runTests(): Promise<TestRun>;
  /** Runs the suite several times, 2 by default, to find unstable tests. */
  baselineFlaky(runs?: number): Promise<Baseline>;
  /** Mutates the given lines. Test files and files of other languages are ignored. */
  mutate(files: readonly FileRanges[], budget: MutationBudget): Promise<MutationResult>;
  /** The file that has, or should get, the tests for a source file. */
  testFileFor(sourcePath: string): string;
  /** Installs the library for property tests where the tests find it, and returns its name. */
  prepareFuzz(): Promise<FuzzLibrary>;
  /** The file for the property tests of a source file. It is a test path. */
  fuzzFileFor(sourcePath: string): string;
  /**
   * One shell line that installs the dependencies and runs one test file, for a person to copy.
   * Undefined when the path cannot be written safely on one line.
   */
  testCommand(file: string): string | undefined;
}

export interface LanguageAdapter {
  readonly language: "typescript" | "python";
  /** Undefined when the repository at `repo` is not one this adapter supports. */
  detect(repo: string): RepoAdapter | undefined;
}
