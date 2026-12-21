import { join } from "node:path";
import { systemClock, type Clock } from "../clock.ts";
import { CONFIG_FILE, loadConfig, type Env } from "../config/load.ts";
import { openGit } from "../git/command.ts";
import { openLedger } from "../ledger/ledger.ts";
import { planReplay } from "../replay/plan.ts";
import { replay, REPLAY_LEDGER_FILE, type ReplayOptions, type ReplaySummary } from "../replay/replay.ts";
import type { ReplaySource } from "../replay/source.ts";
import { EXIT_FAILED, EXIT_OK, EXIT_USAGE, type CliOutput } from "./output.ts";
import type { CliOptions } from "./parser.ts";
import { planLines, type Interval } from "./replay-plan.ts";

const DEFAULT_INTERVAL = "20m";
const UNIT_MS: Readonly<Record<string, number>> = { s: 1000, m: 60_000, h: 3_600_000 };
const MAX_INTERVAL_MS = 24 * 3_600_000;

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

function textOption(options: CliOptions, name: string): string | undefined {
  const value = options[name];
  return typeof value === "string" ? value : undefined;
}

function parseSource(options: CliOptions): Partial<ReplaySource> {
  const [upstream, from] = [textOption(options, "upstream"), textOption(options, "from")];
  return { ...(upstream !== undefined && { upstream }), ...(from !== undefined && { from }) };
}

/** Reads the options of `nightaudit replay --plan`. Throws when they make no sense. */
export function parsePlanOptions(options: CliOptions): { interval: Interval; source: Partial<ReplaySource> } {
  if ((options["once"] ?? options["count"]) !== undefined) {
    throw new Error("--plan cannot be combined with --once or --count");
  }
  if (options["skip-unscoped"] !== undefined) {
    throw new Error("--plan cannot be combined with --skip-unscoped: the plan already marks commits without code in scope");
  }
  const text = textOption(options, "interval") ?? DEFAULT_INTERVAL;
  return { interval: { text, ms: parseInterval(text) }, source: parseSource(options) };
}

export type ParsedReplayOptions = Pick<ReplayOptions, "count" | "intervalMs" | "source"> & { skipUnscoped?: true };

/** Reads the options of `nightaudit replay`. Throws when they make no sense. */
export function parseReplayOptions(options: CliOptions): ParsedReplayOptions {
  const [count, interval] = [textOption(options, "count"), textOption(options, "interval")];
  const once = options["once"] === true;
  if (once && (count ?? interval) !== undefined) {
    throw new Error("--once cannot be combined with --count or --interval");
  }
  return {
    count: once ? 1 : parseCount(count),
    intervalMs: parseInterval(interval ?? DEFAULT_INTERVAL),
    source: parseSource(options),
    ...(options["skip-unscoped"] === true && { skipUnscoped: true as const }),
  };
}

function summaryLine({ applied, skipped, unscoped }: ReplaySummary, skipUnscoped: boolean): string {
  const line = `done: ${String(applied)} replayed, ${String(skipped)} skipped`;
  return skipUnscoped ? `${line}, ${String(unscoped)} left out (no code in scope)` : line;
}

function message(error: unknown): string {
  return `nightaudit replay: ${error instanceof Error ? error.message : String(error)}`;
}

async function replayIn(
  cwd: string,
  env: Env,
  parsed: ParsedReplayOptions,
  output: CliOutput,
  clock: Clock,
): Promise<void> {
  const { mainBranch, scope } = loadConfig(join(cwd, CONFIG_FILE), env).config;
  const { skipUnscoped = false, ...rest } = parsed;
  const now = (): Date => clock.now();
  const log = (line: string): void => {
    output.out(`${now().toISOString()} ${line}`);
  };
  const ledger = openLedger(join(cwd, REPLAY_LEDGER_FILE), { now });
  try {
    const skip = skipUnscoped ? { skipUnscoped: { include: scope.include } } : {};
    const summary = await replay({ ...rest, ...skip, git: openGit(cwd), ledger, clock, log, mainBranch });
    if (summary.applied < parsed.count) log("upstream has no more commits to replay");
    log(summaryLine(summary, skipUnscoped));
  } finally {
    ledger.close();
  }
}

async function planIn(cwd: string, env: Env, parsed: ReturnType<typeof parsePlanOptions>, output: CliOutput): Promise<void> {
  const { mainBranch, scope } = loadConfig(join(cwd, CONFIG_FILE), env).config;
  const ledgerPath = join(cwd, REPLAY_LEDGER_FILE);
  const { source, interval } = parsed;
  const plan = await planReplay({ git: openGit(cwd), ledgerPath, mainBranch, source, include: scope.include });
  if (plan.warning !== undefined) output.err(`nightaudit replay: warning: ${plan.warning}`);
  for (const line of planLines(plan, interval)) output.out(line);
}

export async function runReplay(
  cwd: string,
  env: Env,
  options: CliOptions,
  output: CliOutput,
  clock: Clock = systemClock,
): Promise<number> {
  let work: () => Promise<void>;
  try {
    if (options["plan"] === true) {
      const parsed = parsePlanOptions(options);
      work = () => planIn(cwd, env, parsed, output);
    } else {
      const parsed = parseReplayOptions(options);
      work = () => replayIn(cwd, env, parsed, output, clock);
    }
  } catch (error) {
    output.err(message(error));
    return EXIT_USAGE;
  }
  try {
    await work();
    return EXIT_OK;
  } catch (error) {
    output.err(message(error));
    return EXIT_FAILED;
  }
}
