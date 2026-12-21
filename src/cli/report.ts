import { join, posix } from "node:path";
import { systemClock, type Clock } from "../clock.ts";
import { CONFIG_FILE, loadConfig, type Env } from "../config/load.ts";
import type { NightAuditConfig } from "../config/schema.ts";
import type { LedgerEntry } from "../ledger/entries.ts";
import { openGit } from "../git/command.ts";
import { LEDGER_FILE } from "../ledger/ledger.ts";
import { readLedger } from "../ledger/view.ts";
import { buildReport, type NightReport } from "../report/build.ts";
import { renderCardSvg } from "../report/card.ts";
import { readReportContext } from "../report/context.ts";
import { reportPath, writeReportFile } from "../report/files.ts";
import { renderHtml } from "../report/html.ts";
import { renderMarkdown } from "../report/markdown.ts";
import { formatProvenance, readProvenance, systemProvenanceProbes, type Provenance } from "../report/provenance.ts";
import { finishedCommits, isNight, nightOf } from "../report/night.ts";
import { svgToPng, type SvgToPng } from "../report/png.ts";
import { buildTrends } from "../report/trends.ts";
import { EXIT_FAILED, EXIT_OK, EXIT_USAGE, type CliOutput } from "./output.ts";
import type { CliOptions } from "./parser.ts";

/** Reading the `origin` remote takes a moment, never more. */
const GIT_TIMEOUT_MS = 10_000;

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

/** The picture of the night, or undefined. A missing card is never an error: the reason is one line of output. */
async function drawCard(report: NightReport, toPng: SvgToPng, output: CliOutput): Promise<Uint8Array | undefined> {
  try {
    return await toPng(renderCardSvg(report), output.out);
  } catch (error) {
    output.out(`no card was made: ${error instanceof Error ? error.message : String(error)}`);
    return undefined;
  }
}

/**
 * Writes the files of one night into the checkout. Commits and posts nothing and takes no lock, so
 * it also works during a run.
 */
export async function runReport(
  cwd: string,
  env: Env,
  options: CliOptions,
  output: CliOutput,
  clock: Clock = systemClock,
  toPng: SvgToPng = svgToPng,
  readMade: (config: NightAuditConfig) => Provenance = (config) => readProvenance(systemProvenanceProbes(config.agents)),
): Promise<number> {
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
    const report = buildReport(entries, night, known, await readReportContext(openGit(cwd, GIT_TIMEOUT_MS), night));
    // The versions now, not those of the night: the line says so.
    const provenance = formatProvenance(readMade(config), { rebuilt: true });
    const options = { trends: buildTrends(entries, night, known), provenance };
    const write = (extension: "md" | "html" | "png", content: string | Uint8Array): void => {
      const path = reportPath(config.report.markdownDir, night, extension);
      writeReportFile(cwd, path, content);
      output.out(`wrote ${path}`);
    };
    // Before the Markdown, which shows it only when there is one.
    const png = config.report.image ? await drawCard(report, toPng, output) : undefined;
    const card = png === undefined ? {} : { card: posix.basename(reportPath(config.report.markdownDir, night, "png")) };
    write("md", renderMarkdown(report, { ...options, ...card }));
    if (config.report.html) write("html", renderHtml(report, options));
    if (png !== undefined) write("png", png);
    return EXIT_OK;
  } catch (error) {
    output.err(`nightaudit report: ${error instanceof Error ? error.message : String(error)}`);
    return EXIT_FAILED;
  }
}
