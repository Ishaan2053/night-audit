import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { systemClock, type Clock } from "../clock.ts";
import { CONFIG_FILE, loadConfig, type Env } from "../config/load.ts";
import { localTime } from "../heartbeat/format.ts";
import { LEDGER_FILE } from "../ledger/ledger.ts";
import { acquireLock, LedgerLockedError } from "../ledger/lock.ts";
import { cronServicePid, userCrontab, type Crontab } from "../schedule/cron.ts";
import { ENV_FILE, findEntry, SCHEDULE_LOG, withEntry, withoutEntry } from "../schedule/crontab.ts";
import { siblingScript } from "../paths.ts";
import type { Night } from "../schedule/nights.ts";
import {
  hoursLeft,
  hoursOption,
  lastStart,
  loadSettings,
  nextStart,
  parseAt,
  removeSettings,
  saveSettings,
  type ScheduleSettings,
} from "../schedule/settings.ts";
import { parseHours } from "./hours.ts";
import { EXIT_FAILED, EXIT_OK, EXIT_USAGE, type CliOutput } from "./output.ts";
import type { CliOptions } from "./parser.ts";
import { isProcessAlive } from "./status.ts";

const CLI = siblingScript(import.meta.url, "index");
/** npx keeps its packages in a cache under this folder, and npm can delete them at any time. */
const NPX_CACHE = "/_npx/";
/** Relative to the audited repository. Held by the tick that works, for as long as it works. */
const TICK_LOCK = ".nightaudit/schedule";
const MAX_HOURS = 24;
const NO_CRON = "no sign of the cron service; on WSL2, Debian and Ubuntu start it with 'sudo service cron start'";

export interface ScheduleOverrides {
  crontab?: Crontab;
  clock?: Clock;
  platform?: NodeJS.Platform;
  cronPid?: () => number | undefined;
  /** The CLI that the crontab entry starts. */
  cli?: string;
  /** Does what `nightaudit run --hours <hours>` does and returns its exit code. */
  startRun?: (hours: string, path: string) => Promise<number>;
}

interface Context extends Required<Omit<ScheduleOverrides, "crontab" | "startRun">> {
  cwd: string;
  env: Env;
  output: CliOutput;
  crontab: () => Crontab;
  startRun: NonNullable<ScheduleOverrides["startRun"]>;
}

class UsageError extends Error {}

/** Reads the options of `schedule install`. */
function installOptions({ at, hours }: CliOptions): { at: string; hours: number } {
  try {
    if (typeof at !== "string" || hours === undefined) throw new Error("give --at <HH:MM> and --hours <n>");
    parseAt(at);
    return { at, hours: parseHours(hours, MAX_HOURS) ?? MAX_HOURS };
  } catch (error) {
    throw new UsageError(error instanceof Error ? error.message : String(error));
  }
}

/** When the next run starts: at the next tick if the night has begun, otherwise at the start time. */
function nextText({ at, hours }: ScheduleSettings, now: Date): string {
  const time = parseAt(at);
  const next = localTime(nextStart(time, now).toISOString());
  return hoursLeft(lastStart(time, now), hours, now) > 0 ? `${next}; tonight's has begun and is started within 15 minutes if it has not run` : next;
}

/** launchd starts cron on macOS when there is a crontab. */
function cronText({ platform, cronPid }: Context): { runs: boolean; text: string } {
  if (platform === "darwin") return { runs: true, text: "started by macOS when needed" };
  const pid = cronPid();
  return pid === undefined ? { runs: false, text: NO_CRON } : { runs: true, text: `running (pid ${String(pid)})` };
}

async function install(context: Context, options: CliOptions): Promise<number> {
  const { cwd, env, output, clock, cli } = context;
  if (cli.includes(NPX_CACHE)) {
    throw new Error("this Night Audit runs from the npx cache, which npm can delete; clone it and install the schedule from the clone");
  }
  const { at, hours } = installOptions(options);
  loadConfig(join(cwd, CONFIG_FILE), env);
  const crontab = context.crontab();
  // Both before the first write, so that a problem changes nothing.
  const text = withEntry(await crontab.read(), { repo: cwd, at: parseAt(at), node: process.execPath, cli });
  const settings = { at, hours, path: env["PATH"] ?? "" };
  saveSettings(cwd, settings);
  await crontab.write(text);
  output.out(`Scheduled: every night at ${at} for ${String(hours)} h. Next start: ${nextText(settings, clock.now())}`);
  const cron = cronText(context);
  if (!cron.runs) output.err(`Warning: ${cron.text}`);
  if (!existsSync(join(env["HOME"] ?? homedir(), ENV_FILE))) {
    output.err(`Warning: ~/${ENV_FILE} does not exist. cron does not know the variables of your terminal, so put SONAR_TOKEN and the others there.`);
  }
  return EXIT_OK;
}

async function remove({ cwd, output, ...context }: Context): Promise<number> {
  const crontab = context.crontab();
  const before = await crontab.read();
  const isInstalled = findEntry(before, cwd) !== undefined;
  if (isInstalled) await crontab.write(withoutEntry(before, cwd));
  removeSettings(cwd);
  output.out(isInstalled ? "Removed. A run that is active goes on." : "Nothing to remove: this repository has no crontab entry.");
  return EXIT_OK;
}

function nightText(night: Night | undefined): string {
  if (night === undefined) return "none yet";
  const start = localTime(night.start);
  if (night.status === "succeeded") return `${start}, finished`;
  if (night.status === "failed") return `${start}, failed: ${night.error ?? "no reason given"}`;
  return `${start}, not finished; see 'nightaudit status'`;
}

async function status(context: Context): Promise<number> {
  const { cwd, output, clock } = context;
  const entry = findEntry(await context.crontab().read(), cwd);
  const settings = loadSettings(cwd);
  if (entry === undefined) {
    output.out("Schedule: not installed");
    return EXIT_OK;
  }
  if (settings === undefined) throw new Error("the settings of the crontab entry are missing; run 'nightaudit schedule install' again");
  // Loaded only here: Omega is large and would slow down every other command.
  const { latestNight } = await import("../schedule/nights.ts");
  output.out(`Schedule: every night at ${settings.at} for ${String(settings.hours)} h`);
  output.out(`Next:     ${nextText(settings, clock.now())}`);
  output.out(`Last:     ${nightText(await latestNight(cwd))}`);
  output.out(`Cron:     ${cronText(context).text}`);
  output.out(`Entry:    ${entry}`);
  return EXIT_OK;
}

/** Takes a lock, or returns undefined when another process has it. */
function tryLock(path: string): (() => void) | undefined {
  try {
    return acquireLock(path);
  } catch (error) {
    if (error instanceof LedgerLockedError) return undefined;
    throw error;
  }
}

async function work({ cwd, output, clock, startRun }: Context, { at, hours, path }: ScheduleSettings): Promise<number> {
  const releaseLedger = tryLock(join(cwd, LEDGER_FILE));
  // Someone started a run by hand. The night stays due, in case that run ends early.
  if (releaseLedger === undefined) return EXIT_OK;
  releaseLedger();
  const { tick } = await import("../schedule/nights.ts");
  const now = clock.now();
  const start = lastStart(parseAt(at), now);
  const nights = await tick({
    repo: cwd,
    now,
    due: hoursLeft(start, hours, now) > 0 ? start : undefined,
    work: async (night) => {
      const option = hoursOption(hoursLeft(night, hours, clock.now()));
      output.out(`${clock.now().toISOString()} scheduled night of ${localTime(night.toISOString())}: run --hours ${option}`);
      const code = await startRun(option, path);
      if (code !== EXIT_OK) throw new Error(`the run ended with exit code ${String(code)}; see ${SCHEDULE_LOG}`);
    },
  });
  for (const { error } of nights) if (error !== undefined) output.err(`nightaudit schedule: ${error}`);
  return nights.some((night) => night.status !== "succeeded") ? EXIT_FAILED : EXIT_OK;
}

/** What cron calls. Says nothing when there is nothing to do, as that is so most of the time. */
async function runTick(context: Context): Promise<number> {
  const settings = loadSettings(context.cwd);
  if (settings === undefined) throw new Error("nothing is scheduled here; run 'nightaudit schedule install'");
  const release = tryLock(join(context.cwd, TICK_LOCK));
  if (release === undefined) return EXIT_OK;
  try {
    return await work(context, settings);
  } finally {
    release();
  }
}

function perform(context: Context, action: string | undefined, options: CliOptions): Promise<number> {
  if (action === "install") return install(context, options);
  if (Object.keys(options).length > 0) throw new UsageError("--at and --hours belong to 'schedule install'");
  if (action === "remove") return remove(context);
  return action === "status" ? status(context) : runTick(context);
}

export async function runSchedule(
  cwd: string,
  env: Env,
  { action, options }: { action: string | undefined; options: CliOptions },
  output: CliOutput,
  overrides: ScheduleOverrides = {},
): Promise<number> {
  const { crontab } = overrides;
  const context: Context = {
    cwd,
    env,
    output,
    clock: overrides.clock ?? systemClock,
    platform: overrides.platform ?? process.platform,
    cli: overrides.cli ?? CLI,
    cronPid: overrides.cronPid ?? (() => cronServicePid(isProcessAlive)),
    // Not looked up for a tick, which does not need it.
    crontab: () => crontab ?? userCrontab(),
    startRun:
      overrides.startRun ??
      (async (hours, path) => {
        // For this process too: the programs that a run starts inherit it.
        process.env["PATH"] = path;
        const { runRun } = await import("./run.ts");
        // The hours already lead to the end of the night. The end of a killed manual run must not replace it.
        return runRun(cwd, { ...env, PATH: path }, { hours, fresh: true }, output);
      }),
  };
  try {
    return await perform(context, action, options);
  } catch (error) {
    output.err(`nightaudit schedule: ${error instanceof Error ? error.message : String(error)}`);
    return error instanceof UsageError ? EXIT_USAGE : EXIT_FAILED;
  }
}
