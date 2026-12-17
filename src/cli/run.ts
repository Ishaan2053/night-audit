import { join } from "node:path";
import { createPythonAdapter } from "../adapters/python.ts";
import type { LanguageAdapter } from "../adapters/types.ts";
import { createTypeScriptAdapter } from "../adapters/typescript.ts";
import { systemClock, type Clock } from "../clock.ts";
import { CONFIG_FILE, loadConfig, type Env } from "../config/load.ts";
import type { NightAuditConfig } from "../config/schema.ts";
import { openGit } from "../git/command.ts";
import { ghCli, PullRequests, type Gh } from "../git/github.ts";
import { withHeartbeat } from "../heartbeat/heartbeat.ts";
import { LedgerLockedError } from "../ledger/lock.ts";
import { LEDGER_FILE, openLedger } from "../ledger/ledger.ts";
import { runPipeline } from "../pipeline/run.ts";
import type { PipelineDeps } from "../pipeline/types.ts";
import { watch, type WatchResult } from "../pipeline/watch.ts";
import { publishReports } from "../report/publish.ts";
import { createRedactor } from "../report/redact.ts";
import { SonarClient } from "../sonar/client.ts";
import { runTirion } from "../tirion/run.ts";
import { EXIT_FAILED, EXIT_OK, EXIT_USAGE, type CliOutput } from "./output.ts";
import type { CliOptions } from "./parser.ts";

/** Where StrykerJS is kept between runs, relative to the audited repository. */
const TOOL_DIR = ".nightaudit/tools";

/** The adapters that the `language` setting allows. */
export function configuredAdapters(config: NightAuditConfig, cwd: string): Pick<LanguageAdapter, "detect"> {
  const { mutationWorkers } = config.budgets;
  const secretEnv = [config.report.slackWebhookEnv];
  const all = [
    createTypeScriptAdapter({ mutationWorkers, toolDir: join(cwd, TOOL_DIR), secretEnv }),
    createPythonAdapter({ mutationWorkers, secretEnv }),
  ];
  const allowed = all.filter(({ language }) => config.language === "auto" || config.language === language);
  return {
    detect: (repo) => {
      for (const adapter of allowed) {
        const found = adapter.detect(repo);
        if (found !== undefined) return found;
      }
      return undefined;
    },
  };
}

/** Replaces what talks to GitHub, SonarQube, Slack and Tirion, and the adapters. For tests. */
export interface RunOverrides {
  /** Sends the Slack message. */
  send?: typeof fetch;
  gh?: Gh;
  clock?: Clock;
  services?: Partial<Pick<PipelineDeps, "sonar" | "tirion" | "adapters">>;
}

const MAX_HOURS = 168;

/** Reads `--hours`. Throws when it makes no sense. */
function parseHours(given: string | true | undefined): number | undefined {
  if (given === undefined) return undefined;
  const hours = typeof given === "string" && /^\d{1,3}(?:\.\d{1,3})?$/.test(given) ? Number(given) : 0;
  if (hours > 0 && hours <= MAX_HOURS) return hours;
  throw new Error(`--hours must be a number above 0, at most ${String(MAX_HOURS)}, such as 7 or 0.5; got "${String(given)}"`);
}

/** Without a time limit, the run ends when nothing is left to audit. */
async function audit(deps: PipelineDeps, hours: number | undefined): Promise<WatchResult> {
  if (hours !== undefined) return watch(deps, hours);
  const commits = await runPipeline(deps);
  deps.log(commits === 0 ? "nothing merged, nothing to audit" : "the queue is empty");
  return { commits };
}

async function runIn(cwd: string, env: Env, hours: number | undefined, output: CliOutput, overrides: RunOverrides): Promise<void> {
  const { clock = systemClock, services = {} } = overrides;
  const { config, secrets } = loadConfig(join(cwd, CONFIG_FILE), env);
  const now = (): Date => clock.now();
  const log = (line: string): void => {
    output.out(`${now().toISOString()} ${line}`);
  };
  const ledger = openLedger(join(cwd, LEDGER_FILE), { now });
  const git = openGit(cwd);
  const work = async (): Promise<void> => {
    const deps: PipelineDeps = {
      config,
      ledger,
      clock,
      log,
      git,
      pulls: new PullRequests(overrides.gh ?? ghCli(), config.repo, ledger),
      sonar: services.sonar ?? new SonarClient({ projectKey: config.sonar.projectKey, token: secrets.sonarToken, clock }),
      tirion: services.tirion ?? ((request) => runTirion(request, { clock, env: { ...env } })),
      adapters: services.adapters ?? configuredAdapters(config, cwd),
    };
    const { commits, problem } = await audit(deps, hours);
    // Without any finished commit, the report says that nothing was merged. That must be known.
    const isQuiet = problem === undefined && ledger.queue().length === 0;
    // Not a step of the workflow: one night can have many workflows, but has one report.
    if (commits > 0 || isQuiet) await publishReports({ config, secrets, git, ledger, clock, log, send: overrides.send });
    if (problem !== undefined) throw problem;
  };
  try {
    const redact = createRedactor(Object.values(secrets) as (string | undefined)[]);
    await withHeartbeat({ repo: cwd, markdownDir: config.report.markdownDir, ledger, clock, log, redact, hours }, work);
  } finally {
    ledger.close();
  }
}

export async function runRun(
  cwd: string,
  env: Env,
  options: CliOptions,
  output: CliOutput,
  overrides: RunOverrides = {},
): Promise<number> {
  let hours;
  try {
    hours = parseHours(options["hours"]);
  } catch (error) {
    output.err(`nightaudit run: ${error instanceof Error ? error.message : String(error)}`);
    return EXIT_USAGE;
  }
  try {
    await runIn(cwd, env, hours, output, overrides);
    return EXIT_OK;
  } catch (error) {
    if (error instanceof LedgerLockedError) {
      // Normal for a scheduled start: the run that is alive does the work.
      output.out(`A run is already active, so this one ends. ${error.message}`);
      return EXIT_OK;
    }
    output.err(`nightaudit run: ${error instanceof Error ? error.message : String(error)}`);
    return EXIT_FAILED;
  }
}
