import { describe, expect, it } from "vitest";
import type { LedgerEntry } from "../../src/ledger/entries.ts";
import { buildReport } from "../../src/report/build.ts";
import { renderHtml } from "../../src/report/html.ts";
import { renderMarkdown } from "../../src/report/markdown.ts";
import { buildTrends, TREND_NOTE } from "../../src/report/trends.ts";
import { done, entry, mutant, pull } from "./night-ledger.ts";

/** The night `index` days after 2026-12-01. */
function day(index: number): string {
  return new Date(Date.UTC(2026, 11, 1 + index)).toISOString().slice(0, 10);
}

interface Audit {
  agent: boolean | "bot";
  killed: number;
  survived: number;
  /** Survivors that the tests of a merged pull request kill. */
  newKills?: number;
}

let serial = 0;

/** One finished commit on `night`. */
function commitOn(night: string, { agent: kind, killed, survived, newKills = 0 }: Audit): LedgerEntry[] {
  serial += 1;
  const agent = kind === "bot" ? "bot" : kind ? "agent" : "human";
  const sha = String(serial).padStart(7, "0").padEnd(40, "f");
  const at = `${night}T20:00:00.000Z`;
  const survivors = Array.from({ length: survived }, (_, index) => mutant(index + 1));
  const counts = { killed, survived, flakyKills: 0, errors: 0, unattributed: 0 };
  const used = { minutes: 1, mutants: killed + survived, tirionRuns: 0 };
  const fix = { source: "mutator", state: "ready", branch: "b", head: "c".repeat(40), note: "", killed: survivors.slice(0, newKills), unkilled: [], issues: [] };
  const delivered = newKills > 0;
  return [
    entry({ type: "queued", sha }, at),
    done(`${sha}:intake`, { subject: "Change", author: agent, base: "b".repeat(40), files: [] }, at),
    done(`${sha}:mutator`, { baseline: { flaky: [], failing: [] }, counts, survivors, skipped: [], used }, at),
    done(`${sha}:fixer`, { fixes: delivered ? [fix] : [], used }, at),
    ...(delivered ? [done(`${sha}:mutator:pr`, pull(serial), at), done(`${sha}:mutator:merge`, { number: serial }, at)] : []),
    done(`${sha}:gatekeeper`, { pulls: [] }, at),
  ];
}

const THREE = [
  ...commitOn(day(0), { agent: true, killed: 8, survived: 2 }),
  ...commitOn(day(1), { agent: false, killed: 10, survived: 0 }),
  ...commitOn(day(2), { agent: true, killed: 6, survived: 4, newKills: 3 }),
];

function render(entries: readonly LedgerEntry[], night: string) {
  const report = buildReport(entries, night);
  const trends = buildTrends(entries, night);
  return { trends, md: renderMarkdown(report, { trends }), html: renderHtml(report, { trends }) };
}

function trendLines(md: string): string[] {
  const lines = md.split("\n");
  return lines.slice(lines.indexOf("## Trend"));
}

describe("the trend across nights", () => {
  it("compares three nights in order", () => {
    const { trends, md } = render(THREE, day(2));
    expect(trends.map(({ night }) => night)).toEqual([day(0), day(1), day(2)]);
    expect(trends[2]).toEqual({
      night: day(2),
      commits: 1,
      generated: 10,
      killed: 6,
      killedByNewTests: 3,
      merged: 1,
      bugs: 0,
      agent: { commits: 1, withSurvivor: 1 },
      human: { commits: 0, withSurvivor: 0 },
      bot: { commits: 0, withSurvivor: 0 },
    });
    expect(trendLines(md)).toEqual([
      "## Trend",
      "",
      "Kill rate of the changed lines after new tests: 100% to 90%",
      "",
      "| Night | Commits | Kill rate before -> after | Merged | Suspected bugs |",
      "| --- | --- | --- | --- | --- |",
      "| 2026-12-03 | 1 | 60% -> 90% | 1 | 0 |",
      "| 2026-12-02 | 1 | 100% -> 100% | 0 | 0 |",
      "| 2026-12-01 | 1 | 80% -> 80% | 0 | 0 |",
      "",
      "- 2 of 2 agent-written commits had a gap, 0 of 1 human one.",
      `- ${TREND_NOTE}`,
      "",
    ]);
  });

  it("ignores later nights, so the text of a night stays the same", () => {
    const before = render(THREE, day(1));
    const later = [...THREE, ...commitOn(day(5), { agent: false, killed: 1, survived: 1 })];
    const after = render(later, day(1));
    expect(after.trends).toEqual(before.trends);
    expect(after.trends.map(({ night }) => night)).toEqual([day(0), day(1)]);
    expect(after.md).toBe(before.md);
    expect(after.html).toBe(before.html);
  });

  it("has no section with one night", () => {
    const { trends, md, html } = render(commitOn(day(0), { agent: true, killed: 1, survived: 1 }), day(0));
    expect(trends).toHaveLength(1);
    expect(md).not.toContain("## Trend");
    expect(html).not.toContain('<svg role="img"');
  });

  it("writes n/a for a night without mutants, and leaves a gap in the chart", () => {
    const entries = [
      ...commitOn(day(0), { agent: false, killed: 5, survived: 5 }),
      ...commitOn(day(1), { agent: false, killed: 0, survived: 0 }),
      ...commitOn(day(2), { agent: false, killed: 3, survived: 1 }),
    ];
    const { md, html } = render(entries, day(1));
    expect(md).toContain("Kill rate of the changed lines after new tests: 50% to n/a\n");
    expect(md).toContain("| 2026-12-02 | 1 | n/a -> n/a | 0 | 0 |");
    expect(md).not.toMatch(/(?<!\d)0%/);
    // Each line has only its first night: a dot, not a line through the gap.
    expect(html).not.toContain("<polyline");
    expect(html.match(/<circle /g)).toHaveLength(2);
    const later = render(entries, day(2)).html;
    expect(later).not.toContain("<polyline");
    expect(later.match(/<circle /g)).toHaveLength(4);
  });

  it("counts bots apart from agents", () => {
    const entries = [...THREE, ...commitOn(day(2), { agent: "bot", killed: 1, survived: 1 }), ...commitOn(day(2), { agent: "bot", killed: 1, survived: 0 })];
    const { trends, md } = render(entries, day(2));
    expect(trends[2]?.bot).toEqual({ commits: 2, withSurvivor: 1 });
    expect(trends[2]?.agent).toEqual({ commits: 1, withSurvivor: 1 });
    expect(md).toContain("- 2 of 2 agent-written commits had a gap, 0 of 1 human one, 1 of 2 bot ones.");
  });

  it("shows at most 14 of 20 nights", () => {
    const entries = Array.from({ length: 20 }, (_, index) => commitOn(day(index), { agent: index % 2 === 0, killed: index, survived: 1 })).flat();
    const { trends, md } = render(entries, day(19));
    expect(trends).toHaveLength(14);
    expect(trends[0]?.night).toBe(day(6));
    const rows = trendLines(md).filter((line) => /^\| 2026-/.test(line));
    expect(rows).toHaveLength(14);
    expect(rows[0]).toMatch(/^\| 2026-12-20 /);
    expect(md).toContain("- 7 of 7 agent-written commits had a gap, 7 of 7 human ones.");
  });

  it("loads nothing from the network with the chart", () => {
    const { html } = render(THREE, day(2));
    expect(html).not.toMatch(/<(?:script|img|iframe|object|embed)|@import|url\(|\bsrc=/);
    const start = html.indexOf('<svg role="img"');
    const svg = html.slice(start, html.indexOf("</svg>", start) + 6);
    expect(svg).toMatch(/^<svg role="img"[^>]*>\n<title>Kill rate[^<]*<\/title>/);
    expect(svg).not.toMatch(/gradient|url\(|script|style|href/i);
    expect(svg.match(/<polyline /g)).toHaveLength(2);
    expect(html).toContain("<td>60% -&gt; 90%</td>");
  });
});
