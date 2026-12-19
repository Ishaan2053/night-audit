import type { LedgerEntry } from "../ledger/entries.ts";
import { buildReport } from "../report/build.ts";
import { agentsSection, omegaLine, type Inline, type Table } from "../report/content.ts";
import { inline, provenanceLine, renderTable } from "../report/markdown.ts";
import { SLACK_UNCERTAIN } from "../report/needs.ts";
import { nightOf } from "../report/night.ts";
import { MAX_SILENCE_MS, type Beat } from "./beats.ts";
import { clockTime, duration, localTime, utcOffset } from "./format.ts";
import type { AwakeState } from "./keep-awake.ts";
import { cleanedText } from "./leftovers.ts";
import { quickLabel, stepRows, type StepRow } from "./quick-steps.ts";
import { stepRuns, type StepRun } from "./steps.ts";

export interface RunLogInput {
  night: string;
  /** The beats of the night, oldest first. */
  beats: readonly Beat[];
  /** The last beat of an earlier night, so that a kill or gap around noon is not missed. */
  previous?: Beat | undefined;
  entries: readonly LedgerEntry[];
  /** Removes secrets from text that came from outside. */
  redact: (text: string) => string;
  /** What made the run, from `formatProvenance`. The last line, in small print. */
  provenance?: string | undefined;
}

interface Timeline {
  events: string[];
  restarts: number;
  gaps: number;
  gapMs: number;
  /** The longest time with a beat at least every three minutes and without a restart. */
  longestMs: number;
}

function between(from: Beat, to: Beat): number {
  return Date.parse(to.at) - Date.parse(from.at);
}

function limitText({ hours, until, isEndKept }: Beat): string {
  if (hours === undefined) return "until the queue is empty";
  const length = `for ${String(hours)} h`;
  if (until === undefined) return length;
  const end = `until ${clockTime(until)}`;
  return isEndKept === true ? `${end} (planned end kept after a restart)` : `${length}, ${end}`;
}

function startText(beat: Beat, previous: Beat | undefined): string {
  const limit = `${limitText(beat)}${beat.cleaned === undefined ? "" : `; ${cleanedText(beat.cleaned)}`}`;
  if (previous === undefined || previous.event === "end") return `run started, ${limit}`;
  return `**restart**, ${limit}: the run before did not end properly, its last sign of life was at ${localTime(previous.at)}`;
}

function endText({ problem }: Beat, redact: RunLogInput["redact"]): string {
  return problem === undefined ? "run ended" : `run ended with a problem: ${inline({ code: redact(problem) })}`;
}

function readTimeline({ beats, previous, redact }: RunLogInput): Timeline {
  const timeline: Timeline = { events: [], restarts: 0, gaps: 0, gapMs: 0, longestMs: 0 };
  const add = ({ at }: Beat, text: string): void => {
    timeline.events.push(`- ${localTime(at)}: ${text}`);
  };
  let before = previous;
  let unbrokenSince = beats[0];
  for (const beat of beats) {
    const silence = before === undefined || before.event === "end" ? 0 : between(before, beat);
    const isGap = silence > MAX_SILENCE_MS;
    if (isGap && before !== undefined) {
      timeline.gaps += 1;
      timeline.gapMs += silence;
      add(beat, `**gap**: no sign of life for ${duration(silence)}, since ${localTime(before.at)}`);
    }
    if (beat.event === "start") {
      if (before !== undefined && before.event !== "end") timeline.restarts += 1;
      add(beat, startText(beat, before));
    }
    if (beat.event === "end") add(beat, endText(beat, redact));
    if (isGap || beat.event === "start") unbrokenSince = beat;
    if (unbrokenSince !== undefined) timeline.longestMs = Math.max(timeline.longestMs, between(unbrokenSince, beat));
    before = beat;
  }
  return timeline;
}

function resultText({ state, reason = "" }: StepRun, redact: RunLogInput["redact"]): string {
  if (state === "open") return "not finished";
  if (state === "interrupted") return "**interrupted**, started again later";
  if (state === "done") return state;
  const why = inline({ code: redact(reason) }).replaceAll("|", String.raw`\|`);
  return `${state === "parked" ? "parked" : "failed, tried again"}: ${why}`;
}

function stepRow(step: StepRun, redact: RunLogInput["redact"]): string {
  const { label, startedAt, endedAt } = step;
  const took = endedAt === undefined ? "" : duration(Date.parse(endedAt) - Date.parse(startedAt));
  return `| ${localTime(startedAt)} | ${endedAt === undefined ? "" : localTime(endedAt)} | ${took} | ${label} | ${resultText(step, redact)} |`;
}

function rowText(row: StepRow, redact: RunLogInput["redact"]): string {
  if (row.kind === "step") return stepRow(row.step, redact);
  return `| ${localTime(row.startedAt)} | ${localTime(row.endedAt)} | ${duration(row.tookMs)} | ${quickLabel(row)} | done |`;
}

/** How long the run lasted, from the first to the last beat of the night. */
function headline({ beats }: RunLogInput, { restarts, gaps }: Timeline): string {
  const first = beats[0];
  const last = beats.at(-1);
  if (first === undefined || last === undefined) return "No heartbeat";
  const span = `**Ran for ${duration(between(first, last))}**, from ${localTime(first.at)} to ${localTime(last.at)}`;
  return `${span}: ${String(restarts)} restarts after an interruption, ${String(gaps)} gaps longer than ${duration(MAX_SILENCE_MS)}.`;
}

/** The same lines as in the report, from the commits that the night finished. */
function reportItems({ entries, night }: RunLogInput): string[] {
  const report = buildReport(entries, night);
  const line = omegaLine(report.agents);
  return [...(line === undefined ? [] : [`- Omega: ${line}`]), ...(report.slackUncertain ? [`- ${SLACK_UNCERTAIN}`] : [])];
}

function redactCells({ head, rows }: Table, redact: RunLogInput["redact"]): Table {
  const clean = (part: Inline): Inline => (typeof part === "object" && "code" in part ? { code: redact(part.code) } : part);
  return { head, rows: rows.map((row) => row.map(clean)) };
}

/** The table of agents of the report, under its own heading. Empty when no agent ran. */
function agentsBlocks({ entries, night, redact }: RunLogInput): string[] {
  const table = agentsSection(buildReport(entries, night))?.table;
  return table === undefined ? [] : ["## Agents", renderTable(redactCells(table, redact))];
}

const AWAKE_TEXT: Readonly<Record<AwakeState, string>> = {
  windows: "windows",
  caffeinate: "caffeinate",
  "systemd-inhibit": "systemd-inhibit",
  none: "no: no tool found",
  off: "off in nightaudit.yml",
};

/** From the last start of the night that recorded it; none without a time limit. */
function awakeItems(beats: readonly Beat[]): string[] {
  const awake = beats.findLast(({ event, awake }) => event === "start" && awake !== undefined)?.awake;
  return awake === undefined ? [] : [`- Kept the machine awake: ${AWAKE_TEXT[awake]}`];
}

function summary(input: RunLogInput, { restarts, gaps, gapMs, longestMs }: Timeline): string[] {
  const { beats } = input;
  const last = beats.at(-1);
  const idle = beats.filter(({ event, doing }) => event === "beat" && doing === null).length;
  const total = beats.filter(({ event }) => event === "beat").length;
  const silent = gaps === 0 ? "none" : `**${String(gaps)}**, ${duration(gapMs)} in total`;
  return [
    last === undefined ? "- No heartbeat" : `- ${last.event === "end" ? "Ended" : "Last sign of life"}: ${localTime(last.at)}`,
    `- Longest time without a restart or gap: ${duration(longestMs)}`,
    `- Restarts after an interruption: ${String(restarts)}`,
    `- Gaps longer than ${duration(MAX_SILENCE_MS)}: ${silent}`,
    `- Heartbeats, one per minute: ${String(total)}, of which ${String(idle)} while waiting because nothing was merged`,
    ...awakeItems(beats),
    ...reportItems(input),
  ];
}

/** The run log of one night as Markdown, from the heartbeat log and the ledger. */
export function renderRunLog(input: RunLogInput): string {
  const { night, beats, entries, redact } = input;
  const timeline = readTimeline(input);
  const steps = stepRuns(entries).filter(({ startedAt }) => nightOf(startedAt) === night);
  const zone = beats[0] === undefined ? "" : ` (${utcOffset(beats[0].at)})`;
  const table = ["| Started | Ended | Took | Step | Result |", "|---|---|---|---|---|", ...stepRows(steps).map((row) => rowText(row, redact))];
  const blocks = [
    `# Night Audit run log, night of ${night}`,
    headline(input, timeline),
    `Written by the run itself. Times are local${zone}.`,
    summary(input, timeline).join("\n"),
    "## Run",
    timeline.events.length === 0 ? "Continues from the night before." : timeline.events.join("\n"),
    "## Steps",
    steps.length === 0 ? "No step was started." : table.join("\n"),
    ...agentsBlocks(input),
    ...provenanceLine(input.provenance),
  ];
  return `${blocks.join("\n\n")}\n`;
}
