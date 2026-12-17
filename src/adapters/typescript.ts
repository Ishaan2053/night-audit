import { realpathSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { detectNode, type NodeProject } from "../init/detect.ts";
import { compareRuns } from "./baseline.ts";
import { installArgs, runPackageManager } from "./node-install.ts";
import { isMutable, isNodeTestPath, nodeTestFile } from "./node-paths.ts";
import { runNodeTests } from "./node-tests.ts";
import { ensureStryker, runStryker } from "./stryker.ts";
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

const SECRET_ENV = ["GITHUB_TOKEN", "GH_TOKEN", "SONAR_TOKEN", "NIGHTAUDIT_SLACK_WEBHOOK"];

/** Environment changes for processes that run code from the repository or its dependencies. */
function childEnv(secrets: readonly string[]): NodeJS.ProcessEnv {
  return {
    ...Object.fromEntries([...SECRET_ENV, ...secrets].map((name) => [name, undefined])),
    // "production" would leave out the development dependencies.
    NODE_ENV: undefined,
    // Set by pnpm when it starts us; it would make our own packages visible to the repository.
    NODE_PATH: undefined,
    // Package managers start with `#!/usr/bin/env node`.
    PATH: [dirname(process.execPath), process.env["PATH"] ?? ""].join(delimiter),
  };
}

async function withTempDir<T>(work: (dir: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(join(realpathSync(tmpdir()), "nightaudit-"));
  try {
    return await work(dir);
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 3 });
  }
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
    this.#env = childEnv(options.secretEnv ?? []);
  }

  install(): Promise<void> {
    return runPackageManager(this.#project.packageManager, installArgs(this.#project), this.#repo, this.#env);
  }

  runTests(): Promise<TestRun> {
    return withTempDir((dir) => runNodeTests(this.#repo, this.#project.testRunner, dir, this.#env));
  }

  async baselineFlaky(runs = 2): Promise<Baseline> {
    if (!Number.isSafeInteger(runs) || runs < 2) throw new RangeError("A baseline needs at least 2 runs");
    const results: TestRun[] = [];
    while (results.length < runs) results.push(await this.runTests());
    return compareRuns(results);
  }

  async mutate(files: readonly FileRanges[], budget: MutationBudget): Promise<MutationResult> {
    const mutable = files.filter(({ path, ranges }) => ranges.length > 0 && isMutable(path));
    if (mutable.length === 0) return { mutants: [], skipped: [] };
    const { testRunner: runner } = this.#project;
    const { mutationWorkers: workers, toolDir } = this.#options;
    const tool = await ensureStryker(this.#repo, runner, toolDir, this.#env);
    return withTempDir((workDir) =>
      runStryker({ repo: this.#repo, runner, tool, workDir, workers, env: this.#env }, mutable, budget),
    );
  }

  isTestPath(path: string): boolean {
    return isNodeTestPath(path);
  }

  testFileFor(sourcePath: string): string {
    return nodeTestFile(this.#repo, this.#project.testDirs, sourcePath);
  }
}

/** TypeScript and JavaScript with Vitest or Jest, mutated by StrykerJS. */
export function createTypeScriptAdapter(options: TypeScriptAdapterOptions): LanguageAdapter {
  return {
    language: "typescript",
    detect: (repo) => {
      const project = detectNode(repo);
      return project === undefined ? undefined : new NodeRepoAdapter(repo, project, options);
    },
  };
}
