import type { NightReport } from "./build.ts";
import { trendChart } from "./chart.ts";
import {
  count,
  facts,
  isQuiet,
  needsSection,
  pullsIn,
  QUIET,
  sections,
  type Inline,
  type Item,
  type RenderOptions,
  type Section,
  type Table,
} from "./content.ts";
import { headline } from "./headline.ts";
import { trendSection, type NightPoint } from "./trends.ts";

const PITCH = "Your agents ship all day. This checks their work all night.";

const STYLE = `
* { box-sizing: border-box; }
body { margin: 0; background: #0b1020; color: #e6e9f5; font: 16px/1.5 system-ui, sans-serif; }
.card { width: 1200px; height: 630px; padding: 56px 64px; overflow: hidden; display: flex; flex-direction: column;
  justify-content: space-between; background: linear-gradient(135deg, #131a35, #0b1020 70%); }
.card h1 { margin: 0; font-size: 56px; line-height: 1.1; }
.card p { margin: 8px 0 0; font-size: 26px; color: #a9b2d3; }
.card .headline { margin-top: 16px; font-size: 28px; font-weight: 600; line-height: 1.3; color: #e6e9f5; }
.card .quiet { margin: 0; font-size: 60px; font-weight: 700; color: #e6e9f5; }
.tiles { display: grid; grid-template-columns: repeat(4, 1fr); gap: 20px; }
.tile { padding: 24px; border: 1px solid #2b3563; border-radius: 16px; background: #161e3d; }
.tile b { display: block; font-size: 60px; line-height: 1.1; color: #ffd479; }
.tile span { display: block; margin-top: 8px; font-size: 21px; line-height: 1.3; color: #c5cce6; }
main { max-width: 1200px; padding: 32px 64px 64px; }
table { border-collapse: collapse; }
th, td { padding: 6px 24px 6px 0; border-bottom: 1px solid #2b3563; text-align: left; vertical-align: top; }
h2 { margin: 32px 0 8px; color: #ffd479; }
a { color: #8fb8ff; }
code, pre { font-family: ui-monospace, monospace; font-size: 14px; background: #161e3d; border-radius: 4px; }
code { padding: 1px 5px; overflow-wrap: anywhere; }
pre { padding: 12px; overflow-x: auto; }
`;

function escape(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function inline(part: Inline): string {
  if (typeof part === "string") return escape(part);
  if ("url" in part) return `<a href="${escape(part.url)}">${escape(part.text)}</a>`;
  return `<code>${escape(part.code)}</code>`;
}

function item({ line, output = "", command }: Item): string {
  const reproduce = command === undefined ? "" : `<pre>${escape(command)}</pre>`;
  const block = output.trim() === "" ? "" : `<pre>${escape(output)}</pre>`;
  return `<li>${line.map(inline).join("")}${reproduce}${block}</li>`;
}

function renderTable({ head, rows }: Table): string {
  const header = `<tr>${head.map((name) => `<th>${escape(name)}</th>`).join("")}</tr>`;
  const body = rows.map((row) => `<tr>${row.map((part) => `<td>${inline(part)}</td>`).join("")}</tr>`);
  return `\n<table>\n${[header, ...body].join("\n")}\n</table>`;
}

function section({ title, intro, items, table }: Section): string {
  const text = intro === undefined ? "" : `\n<p>${escape(intro)}</p>`;
  const shown = table === undefined ? "" : renderTable(table);
  const list = items.length === 0 ? "" : `\n<ul>\n${items.map(item).join("\n")}\n</ul>`;
  return `<h2>${escape(title)}</h2>${text}${shown}${list}`;
}

function tiles(report: NightReport): string {
  const { commits, mutants, parked, bugs } = report;
  const agents = commits.filter(({ author }) => author === "agent").length;
  const waiting = count(pullsIn(report, "waiting").length, "PR");
  const merged = pullsIn(report, "merged").length;
  const shown: [number, string][] = [
    [commits.length, `${commits.length === 1 ? "commit" : "commits"} audited, ${String(agents)} agent-written`],
    [mutants.killed, `of ${count(mutants.generated, "mutant")} killed, ${String(mutants.killedByNewTests)} more by new tests`],
    [merged, `${merged === 1 ? "fix" : "fixes"} merged`],
    [bugs.length, `suspected ${bugs.length === 1 ? "bug" : "bugs"}, ${waiting} waiting, ${String(parked.length)} parked`],
  ];
  const html = shown.map(([value, label]) => `<div class="tile"><b>${String(value)}</b><span>${escape(label)}</span></div>`);
  return `<div class="tiles">\n${html.join("\n")}\n</div>`;
}

/** The section with its chart. Empty with fewer than two nights. */
function trend(points: readonly NightPoint[]): string {
  const shown = trendSection(points);
  return shown === undefined ? "" : `\n${section(shown)}\n${trendChart(points)}`;
}

function details(report: NightReport, { trends = [] }: RenderOptions): string {
  const rows = Object.values(facts(report)).map(({ label, value }) => `<tr><th>${escape(label)}</th><td>${escape(value)}</td></tr>`);
  const needs = needsSection(report);
  const first = needs === undefined ? "" : `${section(needs)}\n`;
  const rest = `${sections(report).map(section).join("\n")}${trend(trends)}`;
  return `<main>\n${first}<table>\n${rows.join("\n")}\n</table>\n${rest}\n</main>\n`;
}

/** The report as one file that loads nothing. The first 1200x630 pixels are a card for a screenshot. */
export function renderHtml(report: NightReport, options: RenderOptions = {}): string {
  const quiet = isQuiet(report);
  const { budget } = facts(report);
  const footer = quiet ? "" : `<p>Budget used: ${escape(budget.value)}</p>\n`;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:">
<meta name="viewport" content="width=1200">
<link rel="icon" href="data:,">
<title>Night Audit, night of ${escape(report.night)}</title>
<style>${STYLE}</style>
</head>
<body>
<section class="card">
<header><h1>Night Audit</h1><p>Night of ${escape(report.night)}</p>${quiet ? "" : `<p class="headline">${escape(headline(report))}</p>`}</header>
${quiet ? `<p class="quiet">${QUIET}</p>` : tiles(report)}
<footer>${footer}<p>${PITCH}</p></footer>
</section>
${quiet ? "" : details(report, options)}</body>
</html>
`;
}
