import { realpathSync } from "node:fs";
import { findPython } from "../git/executable.ts";
import { detectPython, type PythonProject } from "../init/detect.ts";
import { MUTMUT_VERSION, runMutmut } from "./mutmut.ts";
import { HYPOTHESIS_REQUIREMENT } from "./fuzz.ts";
import { installVenv, pipInstall, venvEnv } from "./python-env.ts";
import { isPythonMutable, isPythonTestPath, pythonFuzzFile, pythonTestFile } from "./python-paths.ts";
import { runPytest } from "./python-tests.ts";
import { runBaseline, withoutSecrets, withTempDir } from "./shared.ts";
import { pythonTestCommand } from "./test-command.ts";
import type {
  Baseline,
  FileRanges,
  LanguageAdapter,
  MutationBudget,
  MutationResult,
  RepoAdapter,
  TestRun,
} from "./types.ts";

export interface PythonAdapterOptions {
  /** `budgets.mutationWorkers` */
  mutationWorkers: number;
  /** Names of more environment variables that the repository's code must not see. */
  secretEnv?: readonly string[];
  /** The Python that creates the environment. The system's `python3` by default. */
  python?: string;
}

class PythonRepoAdapter implements RepoAdapter {
  readonly #repo: string;
  readonly #project: PythonProject;
  readonly #options: PythonAdapterOptions;
  readonly #env: NodeJS.ProcessEnv;
  /** pip runs once per checkout; a failed install is tried again. */
  #fuzzInstall: Promise<void> | undefined;

  constructor(repo: string, project: PythonProject, options: PythonAdapterOptions) {
    this.#repo = realpathSync(repo);
    this.#project = project;
    this.#options = options;
    this.#env = { ...withoutSecrets(options.secretEnv), ...venvEnv(this.#repo) };
  }

  install(): Promise<void> {
    const installs = [...this.#project.pipInstalls, `mutmut==${MUTMUT_VERSION}`];
    return installVenv(this.#repo, this.#options.python ?? findPython(), installs, this.#env);
  }

  runTests(): Promise<TestRun> {
    return withTempDir((dir) => runPytest(this.#repo, dir, this.#env));
  }

  baselineFlaky(runs = 2): Promise<Baseline> {
    return runBaseline(() => this.runTests(), runs);
  }

  async mutate(files: readonly FileRanges[], budget: MutationBudget): Promise<MutationResult> {
    const mutable = files.filter(({ path, ranges }) => ranges.length > 0 && isPythonMutable(path));
    if (mutable.length === 0) return { status: "tested", mutants: [], skipped: [] };
    const { sourceDirs } = this.#project;
    const { mutationWorkers: workers } = this.#options;
    return withTempDir((workDir) =>
      runMutmut({ repo: this.#repo, sourceDirs, workDir, workers, env: this.#env }, mutable, budget),
    );
  }

  isTestPath(path: string): boolean {
    return isPythonTestPath(path);
  }

  testFileFor(sourcePath: string): string {
    return pythonTestFile(this.#repo, this.#project.testDirs, sourcePath);
  }

  /** Into the environment of `install`, which must have run. */
  async prepareFuzz(): Promise<"hypothesis"> {
    this.#fuzzInstall ??= pipInstall(this.#repo, [HYPOTHESIS_REQUIREMENT], this.#env).catch((error: unknown) => {
      this.#fuzzInstall = undefined;
      throw error;
    });
    await this.#fuzzInstall;
    return "hypothesis";
  }

  fuzzFileFor(sourcePath: string): string {
    return pythonFuzzFile(this.#project.testDirs, sourcePath);
  }

  testCommand(file: string): string | undefined {
    return pythonTestCommand(file);
  }
}

/** Python with pytest, mutated by mutmut. */
export function createPythonAdapter(options: PythonAdapterOptions): LanguageAdapter {
  return {
    language: "python",
    detect: (repo) => {
      const project = detectPython(repo);
      return project === undefined ? undefined : new PythonRepoAdapter(repo, project, options);
    },
  };
}
