import type { LedgerEntry } from "../ledger/entries.ts";
import { buildReport, type NightReport, type ReportedCommit } from "./build.ts";
import type { Item, Section } from "./content.ts";
import { finishedCommits, nightOf } from "./night.ts";

/** How many commits of one author there were, and how many of them had a surviving mutant. */
export interface AuthorCount {
  commits: number;
  withSurvivor: number;
}

/** The numbers of one night. Nothing else: no text from the ledger. */
export interface NightPoint {
  night: string;
  commits: number;
  generated: number;
  killed: number;
  killedByNewTests: number;
  merged: number;
  bugs: number;
  agent: AuthorCount;
  human: AuthorCount;
  /** Bots that are not coding agents, such as Renovate. */
  bot: AuthorCount;
}

/** The most nights that a report compares. */
export const TREND_NIGHTS = 14;

function authorCount(commits: readonly ReportedCommit[], author: ReportedCommit["author"]): AuthorCount {
  const own = commits.filter((commit) => commit.author === author);
  return { commits: own.length, withSurvivor: own.filter(({ survivors }) => survivors > 0).length };
}

function pointOf({ night, commits, mutants, pulls, bugs }: NightReport): NightPoint {
  return {
    night,
    commits: commits.length,
    generated: mutants.generated,
    killed: mutants.killed,
    killedByNewTests: mutants.killedByNewTests,
    merged: pulls.filter(({ state }) => state === "merged").length,
    bugs: bugs.length,
    agent: authorCount(commits, "agent"),
    human: authorCount(commits, "human"),
    bot: authorCount(commits, "bot"),
  };
}

/**
 * The numbers of `night` and the nights before it with a finished commit, oldest first, at most `limit`.
 * Only entries up to `night` count, so later nights do not change the result.
 */
export function buildTrends(
  entries: readonly LedgerEntry[],
  night: string,
  secrets: readonly (string | undefined)[] = [],
  limit = TREND_NIGHTS,
): NightPoint[] {
  // `YYYY-MM-DD` sorts by date.
  const known = entries.filter(({ at }) => nightOf(at) <= night);
  const nights = new Set([...finishedCommits(known).values()].map((finish) => finish.night));
  nights.add(night);
  const last = [...nights].sort((a, b) => a.localeCompare(b)).slice(-limit);
  return last.map((each) => pointOf(buildReport(known, each, secrets)));
}

/** A share as a whole percentage, or undefined without mutants. */
export function killRate(killed: number, generated: number): number | undefined {
  return generated === 0 ? undefined : Math.round((killed / generated) * 100);
}

export function rateBefore({ killed, generated }: NightPoint): number | undefined {
  return killRate(killed, generated);
}

export function rateAfter({ killed, killedByNewTests, generated }: NightPoint): number | undefined {
  return killRate(killed + killedByNewTests, generated);
}

function percent(rate: number | undefined): string {
  return rate === undefined ? "n/a" : `${String(rate)}%`;
}

const TREND_HEAD = ["Night", "Commits", "Kill rate before -> after", "Merged", "Suspected bugs"];

function trendRow(point: NightPoint): string[] {
  const rates = `${percent(rateBefore(point))} -> ${percent(rateAfter(point))}`;
  return [point.night, String(point.commits), rates, String(point.merged), String(point.bugs)];
}

function authorsLine(points: readonly NightPoint[]): string {
  const sum = (pick: (point: NightPoint) => AuthorCount): AuthorCount => ({
    commits: points.reduce((total, point) => total + pick(point).commits, 0),
    withSurvivor: points.reduce((total, point) => total + pick(point).withSurvivor, 0),
  });
  const [agent, human, bot] = [sum(({ agent }) => agent), sum(({ human }) => human), sum(({ bot }) => bot)];
  const agents = `${String(agent.withSurvivor)} of ${String(agent.commits)} agent-written ${agent.commits === 1 ? "commit" : "commits"}`;
  const ones = (kind: string, { commits, withSurvivor }: AuthorCount): string =>
    `${String(withSurvivor)} of ${String(commits)} ${kind} ${commits === 1 ? "one" : "ones"}`;
  // Bots only when there were some, so that a report without them reads as before.
  const others = [ones("human", human), ...(bot.commits > 0 ? [ones("bot", bot)] : [])];
  return `${agents} had a gap, ${others.join(", ")}.`;
}

export const TREND_NOTE = "Nights have different commits, so a lower rate does not prove worse code.";

/** The nights compared, newest first. Undefined with fewer than two nights. */
export function trendSection(points: readonly NightPoint[]): Section | undefined {
  const [previous, current] = points.slice(-2);
  if (previous === undefined || current === undefined) return undefined;
  const change = `${percent(rateAfter(previous))} to ${percent(rateAfter(current))}`;
  const items: Item[] = [{ line: [authorsLine(points)] }, { line: [TREND_NOTE] }];
  return {
    title: "Trend",
    intro: `Kill rate of the changed lines after new tests: ${change}`,
    items,
    table: { head: TREND_HEAD, rows: points.toReversed().map(trendRow) },
  };
}
