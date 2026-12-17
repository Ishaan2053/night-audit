import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { CONFIG_FILE, loadConfig, type Env } from "../config/load.ts";
import { openGit } from "../git/command.ts";
import { openLedger } from "../ledger/ledger.ts";
import { replay, REPLAY_LEDGER_FILE, type Clock, type ReplayOptions } from "../replay/replay.ts";
import { EXIT_FAILED, EXIT_OK, EXIT_USAGE, type CliOutput } from "./output.ts";
import type { CliOptions } from "./parser.ts";

const DEFAULT_INTERVAL = "20m";
const UNIT_MS: Readonly<Record<string, number>> = { s: 1000, m: 60_000, h: 3_600_000 };
const MAX_INTERVAL_MS = 24 * 3_600_000;

const systemClock: Clock = {
  now: () => new Date(),
  sleep: (ms) => sleep(ms),
};

function parseInterval(text: string): number {
  const [, amount = "", unit = ""] = /^(\d{1,6})([smh])$/.exec(text) ?? [];
  const ms = Number(amount) * (UNIT_MS[unit] ?? 0);
  if (ms <= 0 || ms > MAX_INTERVAL_MS) {
    throw new Error(`--interval must be a time such as 30s, 20m or 1h, at most 24h; got "${text}"`);
  }
  return ms;
}

function parseCount(text: string | undefined): number {
  if (text === undefined) throw new Error("give --count <n> or --once");
  if (!/^[1-9]\d{0,5}$/.test(text)) throw new Error(`--count must be a whole number above 0; got "${text}"`);
  return Number(text);
}

/** Reads the options of `nightaudit replay`. Throws when they make no sense. */
export function parseReplayOptions(options: CliOptions): Pick<ReplayOptions, "count" | "intervalMs" | "source"> {
  const text = (name: string): string | undefined => {
    const value = options[name];
    return typeof value === "string" ? value : undefined;
  };
  const [upstream, from, count, interval] = [text("upstream"), text("from"), text("count"), text("interval")];
  const once = options["once"] === true;
  if (once && (count ?? interval) !== undefined) {
    throw new Error("--once cannot be combined with --count or --interval");
  }
  return {
    count: once ? 1 : parseCount(count),
    intervalMs: parseInterval(interval ?? DEFAULT_INTERVAL),
    source: { ...(upstream !== undefined && { upstream }), ...(from !== undefined && { from }) },
  };
}

function message(error: unknown): string {
  return `nightaudit replay: ${error instanceof Error ? error.message : String(error)}`;
}

async function replayIn(
  cwd: string,
  env: Env,
  parsed: ReturnType<typeof parseReplayOptions>,
  output: CliOutput,
  clock: Clock,
): Promise<void> {
  const { mainBranch } = loadConfig(join(cwd, CONFIG_FILE), env).config;
  const now = (): Date => clock.now();
  const log = (line: string): void => {
    output.out(`${now().toISOString()} ${line}`);
  };
  const ledger = openLedger(join(cwd, REPLAY_LEDGER_FILE), { now });
  try {
    const { applied, skipped } = await replay({ ...parsed, git: openGit(cwd), ledger, clock, log, mainBranch });
    if (applied < parsed.count) log("upstream has no more commits to replay");
    log(`done: ${String(applied)} replayed, ${String(skipped)} skipped`);
  } finally {
    ledger.close();
  }
}

export async function runReplay(
  cwd: string,
  env: Env,
  options: CliOptions,
  output: CliOutput,
  clock: Clock = systemClock,
): Promise<number> {
  let parsed;
  try {
    parsed = parseReplayOptions(options);
  } catch (error) {
    output.err(message(error));
    return EXIT_USAGE;
  }
  try {
    await replayIn(cwd, env, parsed, output, clock);
    return EXIT_OK;
  } catch (error) {
    output.err(message(error));
    return EXIT_FAILED;
  }
}
