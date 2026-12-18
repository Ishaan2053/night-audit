import { execFile } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, statSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { runPackageManager } from "../adapters/node-install.ts";
import type { LanguageAdapter } from "../adapters/types.ts";
import { CONFIG_FILE, loadConfig, type Env } from "../config/load.ts";
import { createDemoRepo } from "../demo/sample.ts";
import { DEMO_NOTICE, demoOverrides } from "../demo/services.ts";
import { ensureDemoTools, type DemoInstaller } from "../demo/tools.ts";
import { LEDGER_FILE, openLedger } from "../ledger/ledger.ts";
import { readLedger, type LedgerView } from "../ledger/view.ts";
import { summarize } from "../pipeline/reporter.ts";
import { lastFixerResult } from "../pipeline/types.ts";
import { EXIT_FAILED, EXIT_OK, EXIT_USAGE, type CliOutput } from "./output.ts";
import type { CliOptions } from "./parser.ts";
import { runRun } from "./run.ts";

const OPEN_TIMEOUT_MS = 15_000;

/** Replaces the download of the tools, the adapter and the program that opens the report. For tests. */
export interface DemoOverrides {
  install?: DemoInstaller;
  adapters?: Pick<LanguageAdapter, "detect">;
  open?: (path: string) => Promise<void>;
}

/** Where the demo's tools stay between demos: `${XDG_CACHE_HOME:-~/.cache}/nightaudit`. */
export function demoCacheDir(env: Env): string {
  const cache = env["XDG_CACHE_HOME"];
  return join(cache === undefined || cache === "" ? join(homedir(), ".cache") : cache, "nightaudit");
}

/** The directory of the demo: `--dir`, when it is missing or empty, or a new temporary one. */
function chooseDir(cwd: string, value: string | true | undefined): string {
  if (typeof value !== "string") return mkdtempSync(join(realpathSync(tmpdir()), "nightaudit-demo-"));
  const dir = resolve(cwd, value);
  if (existsSync(dir) && (!statSync(dir).isDirectory() || readdirSync(dir).length > 0)) {
    throw new Error(`--dir must be missing or an empty directory: ${dir}`);
  }
  mkdirSync(dir, { recursive: true });
  return dir;
}

/** The progress of one stage, from a line of the run's log, or undefined for other lines. */
export function progressLine(line: string): string | undefined {
  const text = line.replace(/^\d{4}-\d{2}-\d{2}T\S+ /, "");
  const match = /^([0-9a-f]{7} \w+|reporter): (started|parked \(.*\))$/.exec(text);
  if (match === null) return undefined;
  const [, label = "", state = ""] = match;
  // The demo's links are canned, so none is shown as if it were real.
  const shown = state.replaceAll(/https?:\/\/\S*\/pull\/(\d+): /g, "canned pull request #$1: ").replaceAll(/https?:\/\/[^\s)]+/g, "(canned link)");
  return state === "started" ? `  ${label}` : `  ${label}: ${shown}`;
}

function suspectedBugs(ledger: LedgerView, shas: readonly string[]): number {
  return shas.reduce((sum, sha) => sum + (lastFixerResult(ledger, sha)?.fixes.filter(({ state }) => state === "suspected-bug").length ?? 0), 0);
}

function plural(count: number, word: string): string {
  return `${String(count)} ${word}${count === 1 ? "" : "s"}`;
}

/** The newest HTML report in the clone, as an absolute path. */
function htmlReport(clone: string): string | undefined {
  const { config } = loadConfig(join(clone, CONFIG_FILE), {});
  const dir = join(clone, config.report.markdownDir);
  if (!existsSync(dir)) return undefined;
  const pages = readdirSync(dir).filter((name) => name.endsWith(".html")).sort((a, b) => a.localeCompare(b));
  const last = pages.at(-1);
  return last === undefined ? undefined : join(dir, last);
}

/** Starts the program that opens a file on Linux or macOS. */
async function openFile(path: string): Promise<void> {
  const program = process.platform === "darwin" ? "open" : "xdg-open";
  await promisify(execFile)(program, [path], { timeout: OPEN_TIMEOUT_MS });
}

async function openReport(path: string, open: (path: string) => Promise<void>, output: CliOutput): Promise<void> {
  try {
    await open(path);
  } catch (error) {
    output.out(`Note: could not open the report (${error instanceof Error ? error.message : String(error)}); open it yourself.`);
  }
}

async function installTools(env: Env, install: DemoInstaller, output: CliOutput): Promise<string> {
  let isAnnounced = false;
  const announcing: DemoInstaller = (...args) => {
    if (!isAnnounced) output.out("Downloading StrykerJS, Vitest and TypeScript: about 130 MB, once.");
    isAnnounced = true;
    return install(...args);
  };
  return ensureDemoTools(demoCacheDir(env), announcing);
}

/** Runs the audit of the sample in `dir` and prints its outcome. */
async function auditSample(dir: string, modules: string, options: CliOptions, output: CliOutput, overrides: DemoOverrides): Promise<number> {
  output.out(`Sample repository in ${dir}`);
  const { clone, shas } = await createDemoRepo(dir);
  // A new ledger would audit only the newest commit.
  const ledger = openLedger(join(clone, LEDGER_FILE));
  ledger.enqueue(shas);
  ledger.close();
  const base = demoOverrides(dir, modules);
  const services = { ...base.services, ...(overrides.adapters && { adapters: overrides.adapters }) };
  const progress: CliOutput = {
    out: (line) => {
      const shown = progressLine(line);
      if (shown !== undefined) output.out(shown);
    },
    err: output.err,
  };
  // No environment, so that no secret is read.
  const code = await runRun(clone, {}, {}, progress, { ...base, services });
  if (code !== EXIT_OK) return code;
  const view = readLedger(join(clone, LEDGER_FILE));
  const { commits, merged, parked } = summarize(view, shas);
  output.out("");
  output.out(
    `Audited ${plural(commits, "commit")}: ${plural(merged, "pull request")} merged, ${plural(suspectedBugs(view, shas), "suspected bug")}, ${plural(parked, "commit")} parked.`,
  );
  const page = htmlReport(clone);
  if (page === undefined) {
    output.out("No HTML report was written.");
    return EXIT_OK;
  }
  output.out(`Report: ${page}`);
  if (options["open"] === true) await openReport(page, overrides.open ?? openFile, output);
  return EXIT_OK;
}

/** `nightaudit demo`: a full audit of a small sample repository, without accounts or a configuration. */
export async function runDemo(cwd: string, env: Env, options: CliOptions, output: CliOutput, overrides: DemoOverrides = {}): Promise<number> {
  output.out(DEMO_NOTICE);
  let dir: string | undefined;
  if (typeof options["dir"] === "string") {
    try {
      dir = chooseDir(cwd, options["dir"]);
    } catch (error) {
      output.err(`nightaudit demo: ${error instanceof Error ? error.message : String(error)}`);
      return EXIT_USAGE;
    }
  }
  let modules: string;
  try {
    modules = await installTools(env, overrides.install ?? runPackageManager, output);
  } catch (error) {
    output.err(`nightaudit demo: could not install the demo's tools: ${error instanceof Error ? error.message : String(error)}`);
    output.err("'nightaudit drill' shows the same recovery without any download.");
    return EXIT_FAILED;
  }
  try {
    return await auditSample(dir ?? chooseDir(cwd, undefined), modules, options, output, overrides);
  } catch (error) {
    output.err(`nightaudit demo: ${error instanceof Error ? error.message : String(error)}`);
    return EXIT_FAILED;
  }
}
