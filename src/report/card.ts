import { duration } from "../heartbeat/format.ts";
import type { NightReport } from "./build.ts";
import { count, isQuiet, pullsIn, QUIET } from "./content.ts";

/** The size of the picture, the size that Slack and social sites show for a link. */
export const CARD_WIDTH = 1200;
export const CARD_HEIGHT = 630;

/** Quoted, because the first name has a space. Fonts that most Linux and macOS machines have. */
export const CARD_FONT = "'DejaVu Sans', Helvetica, Arial, sans-serif";

/** Every colour of the card. Green and amber only on the pill. */
export const CARD_COLOURS = {
  /** One flat colour: a gradient needs `url(#...)`, which the page does not allow itself. */
  background: "#0e1428",
  text: "#e6e9f5",
  muted: "#a9b2d3",
  track: "#1f2747",
  accent: "#8fb8ff",
  green: "#3ccf7e",
  amber: "#f5a524",
  onPill: "#0b1020",
} as const;

/** Three sizes of text, and the hero. */
const SIZE = { title: 44, fact: 24, small: 22, name: 20, hero: 112 } as const;
/** A generous guess of the width of a character, as a share of the font size, so that text is never wider than guessed. */
const CHAR = 0.62;

const PAD_X = 64;
const INNER = CARD_WIDTH - 2 * PAD_X;
/** The most characters of the repository's name on one line. */
export const TITLE_CHARS = Math.floor(INNER / (SIZE.title * CHAR));
const FACT_GAP = 48;
const FACT_Y = 538;
/** The baseline of the name of Night Audit, below the row of facts and 40 px above the bottom edge. */
export const NAME_Y = CARD_HEIGHT - 40;
const PILL_HEIGHT = 44;
const PILL_PAD = 22;
const HERO_Y = 340;

/** Text from the repository goes on the card, so it is escaped. */
function escapeXml(text: string): string {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

/** Lines of at most `width` characters, split at spaces. A word longer than a line is cut. */
function splitLines(text: string, width: number): string[] {
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(" ").filter((part) => part !== "")) {
    if (line === "") line = word;
    else if (line.length + 1 + word.length <= width) line = `${line} ${word}`;
    else {
      lines.push(line);
      line = word;
    }
    while (line.length > width) {
      lines.push(line.slice(0, width));
      line = line.slice(width);
    }
  }
  return line === "" ? lines : [...lines, line];
}

/** At most `width` characters, cut at the last space if there is one. */
function shorten(line: string, width: number): string {
  if (line.length <= width) return line;
  const space = line.lastIndexOf(" ", width);
  return line.slice(0, space > 0 ? space : width);
}

/** SVG does not break lines. At most `max` lines; what does not fit ends in an ellipsis. */
export function wrapText(text: string, width: number, max: number): string[] {
  const lines = splitLines(text, width);
  if (lines.length <= max) return lines;
  const kept = lines.slice(0, max);
  kept[max - 1] = `${shorten(kept.at(-1) ?? "", width - 1)}…`;
  return kept;
}

/** One line of at most `width` characters; a longer one ends in an ellipsis. */
export function fitLine(text: string, width: number): string {
  return text.length <= width ? text : `${text.slice(0, width - 1)}…`;
}

interface TextOptions {
  x: number;
  y: number;
  size: number;
  fill: string;
  weight?: number;
}

function text(line: string, { x, y, size, fill, weight = 400 }: TextOptions): string {
  return `<text x="${String(x)}" y="${String(y)}" font-size="${String(size)}" font-weight="${String(weight)}" fill="${fill}">${escapeXml(line)}</text>`;
}

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

function rect({ x, y, width, height }: Box, fill: string, radius = 0): string {
  const size = `width="${String(Math.round(width))}" height="${String(height)}"`;
  return `<rect x="${String(Math.round(x))}" y="${String(y)}" ${size} rx="${String(radius)}" fill="${fill}"/>`;
}

/** What needs a person: suspected bugs, pull requests waiting and parked commits. */
export function needsPersonCount(report: NightReport): number {
  return report.bugs.length + pullsIn(report, "waiting").length + report.parked.length;
}

/** The text and colour of the pill. */
export function pillOf(report: NightReport): { label: string; fill: string } {
  const needs = needsPersonCount(report);
  if (needs === 0) return { label: "Nothing needs you", fill: CARD_COLOURS.green };
  return { label: `${count(needs, "thing")} ${needs === 1 ? "needs" : "need"} you`, fill: CARD_COLOURS.amber };
}

function pill(report: NightReport, y: number): string {
  const { label, fill } = pillOf(report);
  const width = label.length * SIZE.small * CHAR + 2 * PILL_PAD;
  const words = text(label, { x: PAD_X + PILL_PAD, y: y + 30, size: SIZE.small, fill: CARD_COLOURS.onPill, weight: 700 });
  return `${rect({ x: PAD_X, y, width, height: PILL_HEIGHT }, fill, PILL_HEIGHT / 2)}\n${words}`;
}

/** The repository, and below it the night and how long the run lasted, when that is known. */
function top(report: NightReport): string {
  const ran = report.runMs === undefined ? "" : ` · ran ${duration(report.runMs)}`;
  const name = fitLine(report.repository ?? "Night Audit", TITLE_CHARS);
  const title = text(name, { x: PAD_X, y: 112, size: SIZE.title, fill: CARD_COLOURS.text, weight: 700 });
  return `${title}\n${text(`Night of ${report.night}${ran}`, { x: PAD_X, y: 152, size: SIZE.small, fill: CARD_COLOURS.muted })}`;
}

function percent(part: number, whole: number): number {
  return Math.round((100 * part) / whole);
}

/** The share of mutants that the tests catch, in whole percent, before and after the night. Undefined without a mutant. */
export function caughtShare({ mutants }: NightReport): { before: number; after: number } | undefined {
  const { generated, killed, killedByNewTests } = mutants;
  if (generated === 0) return undefined;
  return { before: percent(killed, generated), after: Math.min(100, percent(killed + killedByNewTests, generated)) };
}

/** The bar: after in the accent colour, before as a muted mark. */
function bar(before: number, after: number): string {
  const y = HERO_Y + 82;
  const track = rect({ x: PAD_X, y, width: INNER, height: 8 }, CARD_COLOURS.track, 4);
  const filled = rect({ x: PAD_X, y, width: (INNER * after) / 100, height: 8 }, CARD_COLOURS.accent, 4);
  const mark = rect({ x: PAD_X + (INNER * before) / 100 - 2, y: y - 6, width: 4, height: 20 }, CARD_COLOURS.muted, 2);
  return [track, filled, mark].join("\n");
}

function commitsLabel(amount: number): string {
  return amount === 1 ? "commit audited" : "commits audited";
}

function caughtLabel({ mutants: { generated } }: NightReport): string {
  return `of ${count(generated, "mutant")} on the changed lines caught by the tests`;
}

/** The share of mutants caught, before and after; without a mutant, the commits audited. */
function hero(report: NightReport): string {
  const share = caughtShare(report);
  const commits = report.commits.length;
  const value = share === undefined ? String(commits) : `${String(share.before)}% → ${String(share.after)}%`;
  const label = share === undefined ? commitsLabel(commits) : caughtLabel(report);
  const big = text(value, { x: PAD_X, y: HERO_Y, size: SIZE.hero, fill: CARD_COLOURS.accent, weight: 700 });
  const words = text(label, { x: PAD_X, y: HERO_Y + 50, size: SIZE.small, fill: CARD_COLOURS.muted });
  return [big, words, ...(share === undefined ? [] : [bar(share.before, share.after)])].join("\n");
}

export interface CardFact {
  value: number;
  label: string;
}

/** The three facts. Without a mutant, the commits are the hero, so they are not a fact again. */
export function cardFacts(report: NightReport): CardFact[] {
  const commits = report.commits.length;
  // A SonarQube fix is not a test PR.
  const merged = pullsIn(report, "merged").filter(({ source }) => source === "mutator").length;
  const open = Math.max(0, report.issues.found - report.issues.confirmed);
  const facts = [
    { value: commits, label: commitsLabel(commits) },
    { value: merged, label: merged === 1 ? "test PR merged" : "test PRs merged" },
    { value: open, label: open === 1 ? "new SonarQube issue left" : "new SonarQube issues left" },
  ];
  return caughtShare(report) === undefined ? facts.slice(1) : facts;
}

/** The guessed right edge of the row of facts, generous like `CHAR`. */
export function factRowEnd(report: NightReport): number {
  const widths = cardFacts(report).map(({ value, label }) => `${String(value)} ${label}`.length * SIZE.fact * CHAR);
  return PAD_X + widths.reduce((sum, width) => sum + width, 0) + FACT_GAP * Math.max(0, widths.length - 1);
}

/** Value bold, label muted, on one baseline, each after the one before. */
function factRow(report: NightReport): string {
  const y = FACT_Y;
  let x = PAD_X;
  return cardFacts(report)
    .map(({ value, label }) => {
      const spans = `<tspan font-weight="700" fill="${CARD_COLOURS.text}">${String(value)}</tspan><tspan fill="${CARD_COLOURS.muted}"> ${escapeXml(label)}</tspan>`;
      const element = `<text x="${String(x)}" y="${String(y)}" font-size="${String(SIZE.fact)}">${spans}</text>`;
      x += Math.round(`${String(value)} ${label}`.length * SIZE.fact * CHAR) + FACT_GAP;
      return element;
    })
    .join("\n");
}

/** What made the card, small and muted at the bottom right, below the facts. Text only. */
function maker(): string {
  const at = `x="${String(CARD_WIDTH - PAD_X)}" y="${String(NAME_Y)}" text-anchor="end"`;
  return `<text ${at} font-size="${String(SIZE.name)}" font-weight="400" fill="${CARD_COLOURS.muted}">Night Audit</text>`;
}

/** The alt text of the card: the repository, the night, the status and the share of mutants caught when there is one. */
export function cardAlt(report: NightReport): string {
  const repository = report.repository === undefined ? "" : ` of ${report.repository}`;
  const share = caughtShare(report);
  const status = isQuiet(report) ? QUIET : `${pillOf(report).label}.`;
  const caught = isQuiet(report) || share === undefined ? "" : ` ${String(share.before)}% → ${String(share.after)}% ${caughtLabel(report)}.`;
  return `Night Audit card${repository}, night of ${report.night}: ${status}${caught}`.replaceAll(/[[\]]/g, "");
}

function body(report: NightReport): string {
  if (isQuiet(report)) return text(QUIET, { x: PAD_X, y: 340, size: SIZE.fact, fill: CARD_COLOURS.muted });
  return [pill(report, 184), hero(report), factRow(report)].join("\n");
}

/** The card of the night as an SVG of 1200x630, in the colours of the HTML page. Pure. */
export function renderCardSvg(report: NightReport): string {
  const size = `width="${String(CARD_WIDTH)}" height="${String(CARD_HEIGHT)}"`;
  return `<svg xmlns="http://www.w3.org/2000/svg" ${size} viewBox="0 0 ${String(CARD_WIDTH)} ${String(CARD_HEIGHT)}" font-family="${CARD_FONT}">
<rect ${size} fill="${CARD_COLOURS.background}"/>
${top(report)}
${body(report)}
${maker()}
</svg>
`;
}
