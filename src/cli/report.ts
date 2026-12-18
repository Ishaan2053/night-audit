import { join } from "node:path";
import { systemClock, type Clock } from "../clock.ts";
import { CONFIG_FILE, loadConfig, type Env } from "../config/load.ts";
import type { LedgerEntry } from "../ledger/entries.ts";
import { LEDGER_FILE } from "../ledger/ledger.ts";
import { readLedger } from "../ledger/view.ts";
import { buildReport } from "../report/build.ts";
import { reportPath, writeReportFile } from "../report/files.ts";
import { renderHtml } from "../report/html.ts";
import { renderMarkdown } from "../report/markdown.ts";
import { finishedCommits, isNight, nightOf } from "../report/night.ts";
import { buildTrends } from "../report/trends.ts";
import { EXIT_FAILED, EXIT_OK, EXIT_USAGE, type CliOutput } from "./output.ts";
import type { CliOptions } from "./parser.ts";

/** The given night, or the last one with a finished commit. Throws for a night without a ledger. */
function chooseNight(entries: readonly LedgerEntry[], given: string | undefined, now: Date): string {
  const [first] = entries;
  if (first === undefined) throw new Error(`${LEDGER_FILE} is empty or missing; start with 'nightaudit run'`);
  const tonight = nightOf(now);
  const night = given ?? [...finishedCommits(entries).values()].at(-1)?.night ?? tonight;
  const start = nightOf(first.at);
  // Otherwise the report would say that nothing was merged, which is not known.
  if (night < start || night > tonight) throw new Error(`the ledger covers the nights from ${start} to ${tonight}, not ${night}`);
  return night;
}

/**
 * Writes the files of one night into the checkout. Commits and posts nothing and takes no lock, so
 * it also works during a run.
 */
export function runReport(cwd: string, env: Env, options: CliOptions, output: CliOutput, clock: Clock = systemClock): number {
  const date = typeof options["date"] === "string" ? options["date"] : undefined;
  if (date !== undefined && !isNight(date)) {
    output.err(`nightaudit report: --date must be a day such as 2026-12-18; got "${date}"`);
    return EXIT_USAGE;
  }
  try {
    const { config, secrets } = loadConfig(join(cwd, CONFIG_FILE), env);
    const entries = readLedger(join(cwd, LEDGER_FILE)).entries();
    const night = chooseNight(entries, date, clock.now());
    const known = Object.values(secrets) as (string | undefined)[];
    const report = buildReport(entries, night, known);
    const options = { trends: buildTrends(entries, night, known) };
    const write = (extension: "md" | "html", text: string): void => {
      const path = reportPath(config.report.markdownDir, night, extension);
      writeReportFile(cwd, path, text);
      output.out(`wrote ${path}`);
    };
    write("md", renderMarkdown(report, options));
    if (config.report.html) write("html", renderHtml(report, options));
    return EXIT_OK;
  } catch (error) {
    output.err(`nightaudit report: ${error instanceof Error ? error.message : String(error)}`);
    return EXIT_FAILED;
  }
}
