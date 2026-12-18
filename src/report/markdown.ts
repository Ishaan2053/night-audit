import type { NightReport } from "./build.ts";
import { facts, isQuiet, needsSection, QUIET, sections, type Inline, type Item, type Section } from "./content.ts";
import { headline } from "./headline.ts";

const MAX_CODE_LENGTH = 500;

export function inline(part: Inline): string {
  if (typeof part === "string") return part;
  if ("url" in part) return `[${part.text}](${part.url})`;
  // Inside code, GitHub does not act on mentions, links or HTML.
  const text = part.code.replaceAll("`", "'").replaceAll(/\s+/g, " ").trim();
  const short = text.length > MAX_CODE_LENGTH ? `${text.slice(0, MAX_CODE_LENGTH)}…` : text;
  return short === "" ? "(empty)" : `\`${short}\``;
}

function item({ line, output = "" }: Item): string {
  const text = `- ${line.map(inline).join("")}`;
  if (output.trim() === "") return text;
  const block = output.replaceAll("```", "'''").trimEnd().split("\n");
  return [text, "", ...["```text", ...block, "```"].map((row) => (row === "" ? "" : `  ${row}`)), ""].join("\n");
}

function section({ title, intro, items }: Section): string {
  const list = items.map(item).join("\n").trimEnd();
  return [`## ${title}`, ...(intro === undefined ? [] : [intro]), list].join("\n\n");
}

/** The report as a Markdown file. It has no time of writing, so the same night gives the same text. */
export function renderMarkdown(report: NightReport): string {
  const title = `# Night Audit, night of ${report.night}`;
  if (isQuiet(report)) return `${title}\n\n${QUIET}\n`;
  const rows = Object.values(facts(report)).map(({ label, value }) => `| ${label} | ${value} |`);
  const table = ["| | |", "|---|---|", ...rows].join("\n");
  const needs = needsSection(report);
  const first = needs === undefined ? [] : [section(needs)];
  return `${[title, headline(report), ...first, table, ...sections(report).map(section)].join("\n\n")}\n`;
}
