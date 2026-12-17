import { join } from "node:path";
import { createPythonAdapter } from "../adapters/python.ts";
import type { LanguageAdapter } from "../adapters/types.ts";
import { createTypeScriptAdapter } from "../adapters/typescript.ts";
import { systemClock, type Clock } from "../clock.ts";
import { CONFIG_FILE, loadConfig, type Env } from "../config/load.ts";
import type { NightAuditConfig } from "../config/schema.ts";
import { openGit } from "../git/command.ts";
import { ghCli, PullRequests, type Gh } from "../git/github.ts";
import { LedgerLockedError } from "../ledger/lock.ts";
import { LEDGER_FILE, openLedger } from "../ledger/ledger.ts";
import { runPipeline } from "../pipeline/run.ts";
import type { PipelineDeps } from "../pipeline/types.ts";
import { publishReports } from "../report/publish.ts";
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

async function runIn(cwd: string, env: Env, output: CliOutput, overrides: RunOverrides): Promise<void> {
  const { clock = systemClock, services = {} } = overrides;
  const { config, secrets } = loadConfig(join(cwd, CONFIG_FILE), env);
  const now = (): Date => clock.now();
  const log = (line: string): void => {
    output.out(`${now().toISOString()} ${line}`);
  };
  const ledger = openLedger(join(cwd, LEDGER_FILE), { now });
  const git = openGit(cwd);
  try {
    const commits = await runPipeline({
      config,
      ledger,
      clock,
      log,
      git,
      pulls: new PullRequests(overrides.gh ?? ghCli(), config.repo, ledger),
      sonar: services.sonar ?? new SonarClient({ projectKey: config.sonar.projectKey, token: secrets.sonarToken, clock }),
      tirion: services.tirion ?? ((request) => runTirion(request, { clock, env: { ...env } })),
      adapters: services.adapters ?? configuredAdapters(config, cwd),
    });
    log(commits === 0 ? "nothing merged, nothing to audit" : "the queue is empty");
    // Not a step of the workflow: one night can have many workflows, but has one report.
    await publishReports({ config, secrets, git, ledger, clock, log, send: overrides.send });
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
  if (options["hours"] !== undefined) {
    output.err("nightaudit run: --hours is not implemented yet; without it, the run ends when the queue is empty");
    return EXIT_USAGE;
  }
  try {
    await runIn(cwd, env, output, overrides);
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
