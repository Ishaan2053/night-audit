import type { NightReport } from "./build.ts";
import { cardAlt } from "./card.ts";
import {
  facts,
  firstSections,
  isQuiet,
  QUIET,
  sections,
  type Inline,
  type Item,
  type RenderOptions,
  type Section,
  type Table,
} from "./content.ts";
import { headline } from "./headline.ts";
import { trendSection } from "./trends.ts";

const MAX_CODE_LENGTH = 500;

export function inline(part: Inline): string {
  if (typeof part === "string") return part;
  if ("url" in part) return `[${part.text}](${part.url})`;
  // Inside code, GitHub does not act on mentions, links or HTML.
  const text = part.code.replaceAll("`", "'").replaceAll(/\s+/g, " ").trim();
  const short = text.length > MAX_CODE_LENGTH ? `${text.slice(0, MAX_CODE_LENGTH)}…` : text;
  return short === "" ? "(empty)" : `\`${short}\``;
}

/** A fence longer than any run of backticks in the text, so the text cannot end the block. */
function fenceFor(text: string): string {
  const longest = Math.max(0, ...[...text.matchAll(/`+/g)].map(([run]) => run.length));
  return "`".repeat(Math.max(3, longest + 1));
}

/** Rows of a fenced block, indented to belong to the list item. */
function block(language: string, fence: string, rows: readonly string[]): string[] {
  return ["", ...[`${fence}${language}`, ...rows, fence].map((row) => (row === "" ? "" : `  ${row}`))];
}

function item({ line, output = "", command }: Item): string {
  const rows = [`- ${line.map(inline).join("")}`];
  // Whole and unchanged: it is meant to be copied.
  if (command !== undefined) rows.push(...block("sh", fenceFor(command), [command]));
  if (output.trim() !== "") rows.push(...block("text", "```", output.replaceAll("```", "'''").trimEnd().split("\n")));
  return rows.length === 1 ? rows[0] ?? "" : [...rows, ""].join("\n");
}

/** A `|` in a cell would end it. */
function cell(part: Inline): string {
  return inline(part).replaceAll("|", String.raw`\|`);
}

/** A table as Markdown rows. */
export function renderTable({ head, rows }: Table): string {
  const line = (cells: readonly string[]): string => `| ${cells.join(" | ")} |`;
  return [line(head.map(cell)), line(head.map(() => "---")), ...rows.map((row) => line(row.map(cell)))].join("\n");
}

/** Text from outside stays inside code here too, so it cannot end the block. The empty lines make GitHub read the list as Markdown. */
function fold(summary: string, list: string): string {
  return `<details>\n<summary>${summary}</summary>\n\n${list}\n\n</details>`;
}

function section({ title, intro, items, table, folded }: Section): string {
  const list = items.map(item).join("\n").trimEnd();
  const blocks = [`## ${title}`, ...(intro === undefined ? [] : [intro]), ...(table === undefined ? [] : [renderTable(table)])];
  const shown = folded === undefined ? list : fold(folded, list);
  return [...blocks, ...(list === "" ? [] : [shown])].join("\n\n");
}

/** The picture of the night. `file` is relative to the report, so the link works wherever the report is. */
function cardLine(report: NightReport, file: string): string {
  return `![${cardAlt(report)}](${encodeURI(file)})`;
}

/** The notice as a quote, every line of it. */
function noticeQuote(notice: string | undefined): string[] {
  if (notice === undefined) return [];
  return [notice.trimEnd().split("\n").map((line) => (line.trim() === "" ? ">" : `> ${line}`)).join("\n")];
}

/** What made the report, in small print. The line has only version characters, so it needs no escaping. */
export function provenanceLine(provenance: string | undefined): string[] {
  return provenance === undefined ? [] : [`<sub>${provenance}</sub>`];
}

/** The report as a Markdown file. It has no time of writing, so the same night gives the same text. */
export function renderMarkdown(report: NightReport, options: RenderOptions = {}): string {
  const card = options.card === undefined ? [] : [cardLine(report, options.card)];
  const title = [`# Night Audit, night of ${report.night}`, ...noticeQuote(options.notice), ...card].join("\n\n");
  const last = provenanceLine(options.provenance);
  if (isQuiet(report)) return `${[title, QUIET, ...last].join("\n\n")}\n`;
  const rows = Object.values(facts(report)).map(({ label, value }) => `| ${label} | ${value} |`);
  const table = ["| | |", "|---|---|", ...rows].join("\n");
  const first = firstSections(report).map(section);
  const trend = trendSection(options.trends ?? []);
  const rest = [...sections(report), ...(trend === undefined ? [] : [trend])];
  return `${[title, headline(report), ...first, table, ...rest.map(section), ...last].join("\n\n")}\n`;
}
