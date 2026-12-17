import { existsSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { CommandError, runCommand } from "../git/command.ts";
import { trimToBudget } from "./budget.ts";
import { asRecord, readReport } from "./json.ts";
import { runPackageManager } from "./node-install.ts";
import { findPackage, type NodeRunner } from "./node-tests.ts";
import { discoverMutants } from "./stryker-discover.ts";
import { parseStrykerReport } from "./stryker-report.ts";
import type { FileRanges, MutationBudget, MutationResult } from "./types.ts";

export const STRYKER_VERSION = "10.1.1";
/** Stryker needs it to read a tsconfig.json, but does not depend on it. 7 has another API. */
const TYPESCRIPT_VERSION = "6.0.3";

const CORE = "@stryker-mutator/core";
const DISCOVER_TIMEOUT_MS = 2 * 60_000;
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

function majorVersion(packageDir: string): string | undefined {
  const { version } = asRecord(JSON.parse(readFileSync(join(packageDir, "package.json"), "utf8")));
  return typeof version === "string" ? version.split(".")[0] : undefined;
}

/** The repository's own Stryker, if it has the plugin too and works like the one we know. */
function findInstalled(repo: string, plugin: string): StrykerTool | undefined {
  const coreDir = findPackage(repo, CORE);
  const pluginDir = findPackage(repo, plugin);
  if (coreDir === undefined || pluginDir === undefined) return undefined;
  const major = STRYKER_VERSION.split(".")[0];
  return majorVersion(coreDir) === major && majorVersion(pluginDir) === major ? toolAt(coreDir, pluginDir) : undefined;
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
  const plugin = `@stryker-mutator/${runner}-runner`;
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
      const packages = [CORE, plugin].map((name) => `${name}@${STRYKER_VERSION}`);
      const flags = ["--save-exact", "--ignore-scripts", "--no-audit", "--no-fund"];
      await runPackageManager("npm", ["install", ...flags, ...packages, `typescript@${TYPESCRIPT_VERSION}`], staging, env);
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
}

export function strykerConfig(run: Omit<StrykerRun, "repo" | "env">, files: readonly FileRanges[]) {
  return {
    testRunner: run.runner,
    plugins: [run.tool.plugin],
    reporters: ["json"],
    jsonReporter: { fileName: join(run.workDir, "mutation.json") },
    concurrency: run.workers,
    coverageAnalysis: "perTest",
    mutate: mutatePatterns(files),
    tempDirName: join(run.workDir, "sandbox"),
    // Holds our worktrees and tools; Stryker would copy them.
    ignorePatterns: ["/.nightaudit"],
    // By default only tests that import a mutated file run, and Stryker fails when there are none.
    // With all tests, the mutants in an untested file are reported.
    ...(run.runner === "vitest" ? { vitest: { related: false } } : { jest: { enableFindRelatedTests: false } }),
    allowConsoleColors: false,
  };
}

function explain(error: unknown): unknown {
  // Stryker writes its errors to standard output.
  if (!(error instanceof CommandError) || error.stdout === "") return error;
  return new Error(`${error.message}\n${error.stdout.slice(-LOG_TAIL)}`, { cause: error });
}

/** Tests the mutants in the given lines, as many as the budget allows. */
export async function runStryker(
  run: StrykerRun,
  files: readonly FileRanges[],
  budget: MutationBudget,
): Promise<MutationResult> {
  const { repo: cwd, env, tool, workDir } = run;
  const configFile = join(workDir, "stryker.config.json");
  const configure = (selected: readonly FileRanges[]): Promise<void> =>
    writeFile(configFile, JSON.stringify(strykerConfig(run, selected)));

  await configure(files);
  const timeoutMs = Math.min(DISCOVER_TIMEOUT_MS, budget.timeoutMs);
  const planned = await discoverMutants({ bin: tool.bin, configFile, cwd, env, timeoutMs });
  const trimmed = trimToBudget(files, planned, budget.mutants);
  const { skipped } = trimmed;
  if (trimmed.mutants === 0) return { status: "tested", mutants: [], skipped };

  await configure(trimmed.files);
  try {
    await runCommand(process.execPath, [tool.bin, "run", configFile], {
      label: "StrykerJS",
      timeoutMs: budget.timeoutMs,
      cwd,
      env,
    });
  } catch (error) {
    throw explain(error);
  }
  const report = readReport(join(workDir, "mutation.json"));
  if (report === undefined) throw new Error("StrykerJS did not write a report");
  return { status: "tested", mutants: parseStrykerReport(report), skipped };
}
