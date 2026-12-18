import { existsSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { CommandError, runCommand } from "../git/command.ts";
import { trimToBudget } from "./budget.ts";
import { asRecord, readReport } from "./json.ts";
import { runPackageManager } from "./node-install.ts";
import { globLiteral } from "./node-test-runner.ts";
import { findPackage, type NodeRunner } from "./node-tests.ts";
import { discoverMutants } from "./stryker-discover.ts";
import { parseStrykerReport } from "./stryker-report.ts";
import type { FileRanges, MutationBudget, MutationResult } from "./types.ts";

export const STRYKER_VERSION = "10.1.1";
/** Stryker needs it to read a tsconfig.json, but does not depend on it. 7 has another API. */
export const TYPESCRIPT_VERSION = "6.0.3";
/** The Mocha runner of StrykerJS 10.1.1 fails with Mocha 12, although its peer range allows it. */
export const MOCHA_VERSION = "11.8.0";
const MOCHA_MAJORS = new Set(["10", "11"]);

const CORE = "@stryker-mutator/core";
const DISCOVER_TIMEOUT_MS = 2 * 60_000;
const MIN_DRY_RUN_MINUTES = 5;
/** Enough of Stryker's log to see why it failed. */
const LOG_TAIL = 2000;

export interface StrykerTool {
  bin: string;
  /** Absolute, because under pnpm Stryker cannot find the plugin by its name. */
  plugin: string;
}

function toolAt(core: string, plugin: string): StrykerTool {
  return { bin: join(core, "bin/stryker.js"), plugin: join(plugin, "dist/src/index.js") };
}

function versionOf(packageDir: string): string | undefined {
  const { version } = asRecord(JSON.parse(readFileSync(join(packageDir, "package.json"), "utf8")));
  return typeof version === "string" ? version : undefined;
}

function majorVersion(packageDir: string): string | undefined {
  return versionOf(packageDir)?.split(".")[0];
}

/** Throws unless the repository has a Mocha that StrykerJS can run. */
export function checkMochaVersion(repo: string): void {
  const dir = findPackage(repo, "mocha");
  if (dir === undefined) throw new Error("mocha is not installed in the repository");
  const version = versionOf(dir) ?? "of an unknown version";
  if (!MOCHA_MAJORS.has(version.split(".")[0] ?? "")) {
    throw new Error(`Mocha ${version} is not supported by StrykerJS ${STRYKER_VERSION}; use 10 or 11`);
  }
}

/** Mocha and Node's test runner have no option to run only the tests that import a file. */
function findsRelatedTests(runner: NodeRunner): boolean {
  return runner === "vitest" || runner === "jest";
}

/** Node's own tests run through Stryker's runner for TAP, one file at a time. */
function strykerRunner(runner: NodeRunner): string {
  return runner === "node" ? "tap" : runner;
}

function pluginName(runner: NodeRunner): string {
  return `@stryker-mutator/${strykerRunner(runner)}-runner`;
}

function runnerOptions(run: Pick<StrykerRun, "runner" | "testFiles">, related: boolean) {
  switch (run.runner) {
    case "vitest":
      return { vitest: { related } };
    case "jest":
      return { jest: { enableFindRelatedTests: related } };
    case "mocha":
      return {};
    case "node":
      // The default `nodeArgs` start each file with Stryker's hook, which records coverage.
      return { tap: { testFiles: (run.testFiles ?? []).map(globLiteral) } };
  }
}

/** The repository's own Stryker, if it has the plugin too and works like the one we know. */
function findInstalled(repo: string, plugin: string): StrykerTool | undefined {
  const coreDir = findPackage(repo, CORE);
  const pluginDir = findPackage(repo, plugin);
  if (coreDir === undefined || pluginDir === undefined) return undefined;
  const major = STRYKER_VERSION.split(".")[0];
  return majorVersion(coreDir) === major && majorVersion(pluginDir) === major ? toolAt(coreDir, pluginDir) : undefined;
}

/** What `ensureStryker` installs for a runner. */
export function strykerPackages(runner: NodeRunner): string[] {
  const packages = [CORE, pluginName(runner)].map((name) => `${name}@${STRYKER_VERSION}`);
  packages.push(`typescript@${TYPESCRIPT_VERSION}`);
  // npm would otherwise add Mocha 12 for the plugin's peer dependency.
  if (runner === "mocha") packages.push(`mocha@${MOCHA_VERSION}`);
  return packages;
}

/**
 * Finds Stryker in the repository or installs it under `toolDir`, where later runs find it.
 * The repository does not change.
 */
export async function ensureStryker(
  repo: string,
  runner: NodeRunner,
  toolDir: string,
  env: NodeJS.ProcessEnv,
): Promise<StrykerTool> {
  const plugin = pluginName(runner);
  const installed = findInstalled(repo, plugin);
  if (installed !== undefined) return installed;

  const target = join(toolDir, `stryker-${STRYKER_VERSION}-${runner}`);
  const modules = join(target, "node_modules");
  if (!existsSync(target)) {
    await mkdir(toolDir, { recursive: true });
    // Renamed when complete, so an interrupted install is never used.
    const staging = await mkdtemp(join(toolDir, "installing-"));
    try {
      await writeFile(join(staging, "package.json"), '{ "private": true }\n');
      const flags = ["--save-exact", "--ignore-scripts", "--no-audit", "--no-fund"];
      await runPackageManager("npm", ["install", ...flags, ...strykerPackages(runner)], staging, env);
      await rename(staging, target);
    } finally {
      await rm(staging, { recursive: true, force: true });
    }
  }
  return toolAt(join(modules, CORE), join(modules, plugin));
}

/**
 * One `file:start-end` entry per range. Glob characters, as in `[id].ts`, become classes of one
 * character: Stryker turns backslashes into slashes, so those cannot escape them.
 */
export function mutatePatterns(files: readonly FileRanges[]): string[] {
  return files.flatMap(({ path, ranges }) => {
    const literal = path.replace(/[*?[\]()]/g, "[$&]");
    return ranges.map(({ start, end }) => `${literal}:${String(start)}-${String(end)}`);
  });
}

export interface StrykerRun {
  repo: string;
  runner: NodeRunner;
  tool: StrykerTool;
  /** An empty directory outside the repository for the config, the sandbox and the report. */
  workDir: string;
  workers: number;
  env: NodeJS.ProcessEnv;
  /** For Node's test runner: the test files, relative to the repository. */
  testFiles?: readonly string[] | undefined;
}

export interface StrykerLimits {
  /** Run only tests that import a mutated file. Ignored for Mocha and Node's test runner. */
  related: boolean;
  /** Time for the whole run. */
  timeoutMs: number;
}

export function strykerConfig(
  run: Omit<StrykerRun, "repo" | "env">,
  files: readonly FileRanges[],
  limits: StrykerLimits,
) {
  const related = limits.related && findsRelatedTests(run.runner);
  return {
    testRunner: strykerRunner(run.runner),
    plugins: [run.tool.plugin],
    reporters: ["json"],
    jsonReporter: { fileName: join(run.workDir, "mutation.json") },
    concurrency: run.workers,
    coverageAnalysis: "perTest",
    mutate: mutatePatterns(files),
    tempDirName: join(run.workDir, "sandbox"),
    // Holds our worktrees and tools; Stryker would copy them.
    ignorePatterns: ["/.nightaudit"],
    // The first test run uses one worker. Stryker's own limit of 5 minutes is too short for a slow suite.
    dryRunTimeoutMinutes: Math.max(MIN_DRY_RUN_MINUTES, Math.ceil(limits.timeoutMs / 60_000)),
    ...runnerOptions(run, related),
    // Without related tests Stryker then ends without a report instead of failing; see runStryker.
    ...(related ? { allowEmpty: true } : {}),
    allowConsoleColors: false,
  };
}

function explain(error: unknown): unknown {
  // Stryker writes its errors to standard output.
  if (!(error instanceof CommandError) || error.stdout === "") return error;
  return new Error(`${error.message}\n${error.stdout.slice(-LOG_TAIL)}`, { cause: error });
}

async function configure(run: StrykerRun, files: readonly FileRanges[], limits: StrykerLimits): Promise<string> {
  const configFile = join(run.workDir, "stryker.config.json");
  await writeFile(configFile, JSON.stringify(strykerConfig(run, files, limits)));
  return configFile;
}

/** Runs Stryker once. Returns its report, or undefined when it did not write one. */
async function runOnce(run: StrykerRun, files: readonly FileRanges[], limits: StrykerLimits): Promise<unknown> {
  const { repo: cwd, env, tool, workDir } = run;
  const configFile = await configure(run, files, limits);
  try {
    await runCommand(process.execPath, [tool.bin, "run", configFile], {
      label: "StrykerJS",
      timeoutMs: limits.timeoutMs,
      cwd,
      env,
    });
  } catch (error) {
    throw explain(error);
  }
  return readReport(join(workDir, "mutation.json"));
}

/**
 * Tests the mutants in the given lines, as many as the budget allows. Only related tests run. When
 * there are none, all tests run, so that the mutants in an untested file are reported too. Mocha
 * and Node's test runner always run all tests, in one run.
 */
export async function runStryker(
  run: StrykerRun,
  files: readonly FileRanges[],
  budget: MutationBudget,
): Promise<MutationResult> {
  const { repo: cwd, env, tool } = run;
  const related = findsRelatedTests(run.runner);
  const configFile = await configure(run, files, { related, timeoutMs: budget.timeoutMs });
  const timeoutMs = Math.min(DISCOVER_TIMEOUT_MS, budget.timeoutMs);
  const planned = await discoverMutants({ bin: tool.bin, configFile, cwd, env, timeoutMs });
  const trimmed = trimToBudget(files, planned, budget.mutants);
  const { skipped } = trimmed;
  if (trimmed.mutants === 0) return { status: "tested", mutants: [], skipped };

  const started = performance.now();
  let report = await runOnce(run, trimmed.files, { related, timeoutMs: budget.timeoutMs });
  if (report === undefined && related) {
    const left = Math.ceil(budget.timeoutMs - (performance.now() - started));
    report = await runOnce(run, trimmed.files, { related: false, timeoutMs: Math.max(1, left) });
  }
  if (report === undefined) throw new Error("StrykerJS did not write a report");
  return { status: "tested", mutants: parseStrykerReport(report), skipped };
}
