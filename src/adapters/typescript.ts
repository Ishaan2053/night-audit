import { realpathSync } from "node:fs";
import { delimiter, dirname } from "node:path";
import { detectNode, type NodeProject } from "../init/detect.ts";
import { installArgs, runPackageManager } from "./node-install.ts";
import { ensureFastCheck } from "./fuzz.ts";
import { isMutable, isNodeTestPath, nodeFuzzFile, nodeTestFile } from "./node-paths.ts";
import { findNodeTestFiles, NO_NODE_TESTS } from "./node-test-runner.ts";
import { runNodeTests } from "./node-tests.ts";
import { runBaseline, withoutSecrets, withTempDir } from "./shared.ts";
import { nodeTestCommand } from "./test-command.ts";
import { checkMochaVersion, ensureStryker, runStryker } from "./stryker.ts";
import type {
  Baseline,
  FileRanges,
  LanguageAdapter,
  MutationBudget,
  MutationResult,
  RepoAdapter,
  TestRun,
} from "./types.ts";

export interface TypeScriptAdapterOptions {
  /** `budgets.mutationWorkers` */
  mutationWorkers: number;
  /** Where Stryker goes when the repository does not have it. Kept between runs. */
  toolDir: string;
  /** Names of more environment variables that the repository's code must not see. */
  secretEnv?: readonly string[];
}

/** Environment changes for processes that run code from the repository or its dependencies. */
function childEnv(secrets?: readonly string[]): NodeJS.ProcessEnv {
  return {
    ...withoutSecrets(secrets),
    // "production" would leave out the development dependencies.
    NODE_ENV: undefined,
    // Set by pnpm when it starts us; it would make our own packages visible to the repository.
    NODE_PATH: undefined,
    // Package managers start with `#!/usr/bin/env node`.
    PATH: [dirname(process.execPath), process.env["PATH"] ?? ""].join(delimiter),
  };
}

class NodeRepoAdapter implements RepoAdapter {
  readonly #repo: string;
  readonly #project: NodeProject;
  readonly #options: TypeScriptAdapterOptions;
  readonly #env: NodeJS.ProcessEnv;

  constructor(repo: string, project: NodeProject, options: TypeScriptAdapterOptions) {
    this.#repo = realpathSync(repo);
    this.#project = project;
    this.#options = options;
    this.#env = childEnv(options.secretEnv);
  }

  install(): Promise<void> {
    return runPackageManager(this.#project.packageManager, installArgs(this.#project), this.#repo, this.#env);
  }

  runTests(): Promise<TestRun> {
    return withTempDir((dir) => runNodeTests(this.#repo, this.#project.testRunner, dir, this.#env));
  }

  baselineFlaky(runs = 2): Promise<Baseline> {
    return runBaseline(() => this.runTests(), runs);
  }

  async mutate(files: readonly FileRanges[], budget: MutationBudget): Promise<MutationResult> {
    const mutable = files.filter(({ path, ranges }) => ranges.length > 0 && isMutable(path));
    if (mutable.length === 0) return { status: "tested", mutants: [], skipped: [] };
    const { testRunner: runner } = this.#project;
    const { mutationWorkers: workers, toolDir } = this.#options;
    if (runner === "mocha") checkMochaVersion(this.#repo);
    const testFiles = runner === "node" ? findNodeTestFiles(this.#repo) : undefined;
    if (testFiles?.length === 0) {
      return { status: "unsupported", reason: NO_NODE_TESTS, mutants: [], skipped: [] };
    }
    const tool = await ensureStryker(this.#repo, runner, toolDir, this.#env);
    const run = { repo: this.#repo, runner, tool, workers, env: this.#env, testFiles };
    return withTempDir((workDir) => runStryker({ ...run, workDir }, mutable, budget));
  }

  isTestPath(path: string): boolean {
    return isNodeTestPath(path);
  }

  testFileFor(sourcePath: string): string {
    return nodeTestFile(this.#repo, this.#project.testDirs, sourcePath);
  }

  /** The `.nightaudit` directory of the audited repository holds `toolDir`. */
  async prepareFuzz(): Promise<"fast-check"> {
    const install = (args: readonly string[], cwd: string) => runPackageManager("npm", args, cwd, this.#env);
    await ensureFastCheck(dirname(this.#options.toolDir), install);
    return "fast-check";
  }

  fuzzFileFor(sourcePath: string): string {
    return nodeFuzzFile(this.#project.testDirs, sourcePath);
  }

  testCommand(file: string): string | undefined {
    return nodeTestCommand(this.#project, file);
  }
}

/** TypeScript and JavaScript with Vitest, Jest, Mocha or Node's test runner, mutated by StrykerJS. */
export function createTypeScriptAdapter(options: TypeScriptAdapterOptions): LanguageAdapter {
  return {
    language: "typescript",
    detect: (repo) => {
      const project = detectNode(repo);
      return project === undefined ? undefined : new NodeRepoAdapter(repo, project, options);
    },
  };
}
