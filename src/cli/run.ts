import { join } from "node:path";
import { createPythonAdapter } from "../adapters/python.ts";
import type { LanguageAdapter } from "../adapters/types.ts";
import { createTypeScriptAdapter } from "../adapters/typescript.ts";
import { MEMORY_FILE, openMutantMemory } from "../agents/mutant-memory.ts";
import { createAgents } from "../agents/run-agent.ts";
import { systemClock, type Clock } from "../clock.ts";
import { CONFIG_FILE, loadConfig, type Env } from "../config/load.ts";
import type { NightAuditConfig } from "../config/schema.ts";
import { openGit } from "../git/command.ts";
import { ghCli, PullRequests, type Gh } from "../git/github.ts";
import { lastBeat } from "../heartbeat/beats.ts";
import { clockTime } from "../heartbeat/format.ts";
import { cleanLeftovers, systemLeftoverDeps, type LeftoverDeps } from "../heartbeat/leftovers.ts";
import { withHeartbeat } from "../heartbeat/heartbeat.ts";
import { startKeepAwake, systemAwakeProbes, type AwakeState, type KeepAwake } from "../heartbeat/keep-awake.ts";
import { newLimit, planLimit, type TimeLimit } from "../heartbeat/planned-end.ts";
import { LedgerLockedError } from "../ledger/lock.ts";
import { LEDGER_FILE, openLedger } from "../ledger/ledger.ts";
import { retryParkedByMachine } from "../pipeline/auto-retry.ts";
import { confirmFixesForReport } from "../pipeline/confirm.ts";
import { runPipeline } from "../pipeline/run.ts";
import type { PipelineDeps } from "../pipeline/types.ts";
import { watch, type WatchResult } from "../pipeline/watch.ts";
import { nightOf } from "../report/night.ts";
import { publishRunLogs } from "../report/publish-run-log.ts";
import type { SvgToPng } from "../report/png.ts";
import { formatProvenance, readProvenance, systemProvenanceProbes, type Provenance } from "../report/provenance.ts";
import { publishReports, unreportedNights } from "../report/publish.ts";
import { createRedactor } from "../report/redact.ts";
import { createReviewer } from "../review/reviewer.ts";
import { SonarClient } from "../sonar/client.ts";
import { sonarMcpClient, type SonarMcp } from "../sonar/mcp.ts";
import { runTirion } from "../tirion/run.ts";
import { openTrace } from "../trace.ts";
import { parseHours } from "./hours.ts";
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

/** Replaces what talks to GitHub, SonarQube, Slack, Tirion and Claude, and the adapters. For tests. */
export interface RunOverrides {
  /** Sends the Slack message. */
  send?: typeof fetch;
  gh?: Gh;
  clock?: Clock;
  /** Draws the card of the night. */
  toPng?: SvgToPng;
  /** Shown in the report, such as that this is a demo. */
  notice?: string;
  /** Where the report's links to the repository point. `https://github.com/<repo>` by default. */
  repoUrl?: string;
  services?: Partial<Pick<PipelineDeps, "sonar" | "tirion" | "adapters" | "agents" | "reviewer" | "sonarMcp">>;
  /** The processes and temp folders that a killed run left. */
  leftovers?: Partial<Pick<LeftoverDeps, "processes" | "platform" | "tmpDir" | "uid">>;
  /** Keeps the machine awake until the planned end. */
  keepAwake?: (until: Date) => KeepAwake;
  /** What made the run. Read from the machine by default. */
  provenance?: Provenance;
}

/** Read once per run: the line at the end of the report and the run log. */
function provenanceText(config: NightAuditConfig, overrides: RunOverrides): string {
  return formatProvenance(overrides.provenance ?? readProvenance(systemProvenanceProbes(config.agents)));
}

interface RunSettings {
  hours: number | undefined;
  /** Ignore the planned end of a run that was killed. */
  isFresh: boolean;
  /** Audit every commit after this one. */
  since: string | undefined;
}

function readSince(value: string | true | undefined): string | undefined {
  if (value === undefined) return undefined;
  if (value === true || value.trim() === "") throw new Error("--since needs a commit");
  return value;
}

/** Reads `--hours`, `--fresh` and `--since`. Throws when they make no sense. */
function readSettings(options: CliOptions): RunSettings {
  const hours = parseHours(options["hours"]);
  const isFresh = options["fresh"] === true;
  if (isFresh && hours === undefined) throw new Error("--fresh needs --hours: without a time limit there is no planned end to ignore");
  return { hours, isFresh, since: readSince(options["since"]) };
}

/** Call this with the ledger open, so that no other run is alive, and before the first heartbeat. */
function chooseLimit(repo: string, { hours, isFresh }: RunSettings, now: Date, log: (line: string) => void): TimeLimit | undefined {
  if (hours === undefined) return undefined;
  if (isFresh) return newLimit(hours, now);
  try {
    const limit = planLimit(repo, hours, now);
    if (limit.isKept) log(`the run before was killed, so its planned end is kept: ${clockTime(limit.end.toISOString())}; --fresh plans a new one`);
    return limit;
  } catch (error) {
    // The audit is worth more than its log.
    log(`could not read the planned end of the run before: ${error instanceof Error ? error.message : String(error)}`);
    return newLimit(hours, now);
  }
}

/**
 * The night of the last sign of life, whose log a killed run could not commit. Call this before the
 * first heartbeat.
 */
function nightBefore(repo: string, log: (line: string) => void): string[] {
  try {
    const last = lastBeat(repo);
    return last === undefined ? [] : [nightOf(last.at)];
  } catch (error) {
    log(`could not read the heartbeats of the run before: ${error instanceof Error ? error.message : String(error)}`);
    return [];
  }
}

/** Only when an agent would use it, and with a token for it. */
function mcpOpener(config: NightAuditConfig, token: string | undefined): (() => SonarMcp) | undefined {
  if (config.agents.model === "none" || token === undefined) return undefined;
  return () => sonarMcpClient({ token, organization: config.sonar.organization });
}

interface Awake {
  state: AwakeState | undefined;
  stop: () => void;
}

/** Only with a time limit. Logs what it does. */
function keepAwake(
  config: NightAuditConfig,
  limit: TimeLimit | undefined,
  start: (until: Date) => KeepAwake,
  log: (line: string) => void,
): Awake {
  const nothing = (): void => undefined;
  if (limit === undefined) return { state: undefined, stop: nothing };
  if (!config.keepAwake) return { state: "off", stop: nothing };
  const awake = start(limit.end);
  if (awake.method === "none") log(`could not keep the machine awake: ${awake.reason ?? "no tool found"}`);
  else log(`keeping the machine awake until ${clockTime(limit.end.toISOString())} (${awake.method})`);
  return { state: awake.method, stop: awake.stop };
}

/** Without a time limit, the run ends when nothing is left to audit. */
async function audit(deps: PipelineDeps, limit: TimeLimit | undefined): Promise<WatchResult> {
  if (limit !== undefined) return watch(deps, limit.end);
  const commits = await runPipeline(deps);
  deps.log(commits === 0 ? "nothing merged, nothing to audit" : "the queue is empty");
  return { commits };
}

async function runIn(cwd: string, env: Env, settings: RunSettings, output: CliOutput, overrides: RunOverrides): Promise<void> {
  const { clock = systemClock, services = {} } = overrides;
  const { config, secrets } = loadConfig(join(cwd, CONFIG_FILE), env);
  const now = (): Date => clock.now();
  const log = (line: string): void => {
    output.out(`${now().toISOString()} ${line}`);
  };
  const redact = createRedactor(Object.values(secrets) as (string | undefined)[]);
  const provenance = provenanceText(config, overrides);
  const { sink: trace, close: closeTrace } = openTrace(cwd, nightOf(now()), env, log);
  const agents = services.agents ?? createAgents({ config: config.agents, clock, env, redact, trace });
  const reviewer = services.reviewer ?? (agents !== undefined && config.agents.review ? createReviewer(agents) : undefined);
  const sonarMcp = services.sonarMcp ?? mcpOpener(config, secrets.sonarToken);
  const ledger = openLedger(join(cwd, LEDGER_FILE), { now });
  const git = openGit(cwd);
  const memory = config.agents.remember ? openMutantMemory({ file: join(git.dir, MEMORY_FILE), repo: config.repo, clock, log }) : undefined;
  const work = async (limit: TimeLimit | undefined): Promise<void> => {
    const gh = overrides.gh ?? ghCli();
    const deps: PipelineDeps = {
      config,
      ledger,
      clock,
      log,
      git,
      pulls: new PullRequests(gh, config.repo, ledger),
      sonar: services.sonar ?? new SonarClient({ projectKey: config.sonar.projectKey, token: secrets.sonarToken, clock }),
      tirion: services.tirion ?? ((request) => runTirion(request, { clock, env: { ...env } })),
      adapters: services.adapters ?? configuredAdapters(config, cwd),
      ...(agents && { agents }),
      ...(reviewer && { reviewer }),
      ...(sonarMcp && { sonarMcp }),
      ...(memory && { memory }),
      trace,
      redact,
      ...(settings.since !== undefined && { since: settings.since }),
    };
    const { problem } = await audit(deps, limit);
    // Without any finished commit, the report says that nothing was merged. That must be known.
    const isQuiet = problem === undefined && ledger.queue().length === 0;
    // Not a step of the workflow: one night can have many workflows, but has one report.
    // The finished commits can also be those of a run that was killed before it reported them.
    if (isQuiet || unreportedNights(ledger.entries()).length > 0) {
      // Also on a night without a Reporter step: last night's fixes are confirmed tonight. The Reporter
      // step often asks before SonarQube analysed the last merge, so this call waits for that and asks again.
      await confirmFixesForReport(deps);
      const { send, toPng, notice } = overrides;
      await publishReports({ config, secrets, git, ledger, clock, log, send, toPng, gh, notice, provenance, repoUrl: overrides.repoUrl });
    }
    if (problem !== undefined) throw problem;
  };
  try {
    // Only now: the ledger lock says that no run is alive, so what is left belongs to a dead one.
    const cleaned = await cleanLeftovers({ ...systemLeftoverDeps(git, clock, log), ...overrides.leftovers });
    // Once per commit and night, so that a restart cannot loop.
    await retryParkedByMachine({ ledger, night: nightOf(now()), log });
    const limit = chooseLimit(cwd, settings, now(), log);
    const nights = [...nightBefore(cwd, log), nightOf(now())];
    const known = ledger.entries().length;
    const start = overrides.keepAwake ?? ((until: Date) => startKeepAwake({ until, probes: systemAwakeProbes(env["PATH"], now) }));
    const awake = keepAwake(config, limit, start, log);
    try {
      const heartbeat = { repo: cwd, markdownDir: config.report.markdownDir, ledger, clock, log, redact, limit, cleaned, awake: awake.state, provenance };
      try {
        await withHeartbeat(heartbeat, () => work(limit));
      } finally {
        awake.stop();
      }
    } finally {
      // Only now the log has its last line. A plain run with nothing to do leaves no commit.
      const hasWorked = ledger.entries().slice(known).some(({ type }) => type === "step");
      if (limit !== undefined || hasWorked) await publishRunLogs({ config, git, ledger, clock, log, repoUrl: overrides.repoUrl }, [...nights, nightOf(now())]);
    }
  } finally {
    await closeTrace();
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
  let settings;
  try {
    settings = readSettings(options);
  } catch (error) {
    output.err(`nightaudit run: ${error instanceof Error ? error.message : String(error)}`);
    return EXIT_USAGE;
  }
  try {
    await runIn(cwd, env, settings, output, overrides);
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
