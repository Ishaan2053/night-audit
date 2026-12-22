import { describe, expect, it } from "vitest";
import type { JsonValue, LedgerEntry } from "../../src/ledger/entries.ts";
import { mutantKey } from "../../src/pipeline/guardrails.ts";
import { buildReport } from "../../src/report/build.ts";
import { cardAlt } from "../../src/report/card.ts";
import { renderHtml } from "../../src/report/html.ts";
import { renderMarkdown } from "../../src/report/markdown.ts";
import { renderSlack, type SlackMessage } from "../../src/report/slack.ts";
import {
  agentNight,
  BUG_COMMAND,
  busyNight,
  busyNightWithAgents,
  done,
  entry,
  evidenceNight,
  MUST,
  mutant,
  NIGHT,
  nightWithCounts,
  PLAIN_SECRET,
  TOKENS,
} from "./night-ledger.ts";

const LINK = "https://github.com/acme/shop/blob/main/reports/2026-12-18.md";

/** The JSON that the webhook gets, so that every test of the text also covers the blocks. */
function slackJson(message: SlackMessage): string {
  return JSON.stringify(message, null, 2);
}

function render(entries: readonly LedgerEntry[], secrets: string[] = []) {
  const report = buildReport(entries, NIGHT, secrets);
  return { md: renderMarkdown(report), slack: slackJson(renderSlack(report, LINK)), html: renderHtml(report) };
}

describe("the outputs", () => {
  it.each([
    ["busy", busyNight()],
    ["quiet", []],
    ["evidence", evidenceNight()],
  ])("match the snapshots of a %s night", async (name, entries) => {
    const { md, slack, html } = render(entries);
    await expect(md).toMatchFileSnapshot(`snapshots/${name}.md`);
    await expect(`${slack}\n`).toMatchFileSnapshot(`snapshots/${name}.slack.json`);
    await expect(html).toMatchFileSnapshot(`snapshots/${name}.html`);
  });

  it("show the card right below the title, only when there is one", () => {
    for (const report of [buildReport(busyNight(), NIGHT), buildReport([], NIGHT)]) {
      const lines = renderMarkdown(report, { card: "2026-12-18.png" }).split("\n");
      expect(lines.slice(0, 3)).toEqual(["# Night Audit, night of 2026-12-18", "", `![${cardAlt(report)}](2026-12-18.png)`]);
      expect(lines[2]).toMatch(/^!\[Night Audit card, night of 2026-12-18: .+\]\(2026-12-18\.png\)$/);
      expect(renderMarkdown(report)).not.toContain("![");
    }
  });

  it("show a notice under the title and in the card, escaped, also on a quiet night", () => {
    const notice = "A demo <b>& no</b> account.";
    for (const report of [buildReport(busyNight(), NIGHT), buildReport([], NIGHT)]) {
      const md = renderMarkdown(report, { notice, card: "2026-12-18.png" }).split("\n");
      expect(md.slice(0, 4)).toEqual(["# Night Audit, night of 2026-12-18", "", `> ${notice}`, ""]);
      expect(md[4]).toMatch(/^!\[/);
      const html = renderHtml(report, { notice });
      const card = html.slice(html.indexOf('<section class="card">'), html.indexOf("</section>"));
      expect(card).toContain(">A demo &lt;b&gt;&amp; no&lt;/b&gt; account.</p>");
      expect(html).not.toContain("<b>&");
    }
    expect(renderMarkdown(buildReport([], NIGHT), { notice: "one\n\ntwo" })).toContain("> one\n>\n> two\n");
  });

  it("stay the same without a notice", () => {
    for (const report of [buildReport(busyNight(), NIGHT), buildReport([], NIGHT)]) {
      expect(renderMarkdown(report, {})).toBe(renderMarkdown(report));
      expect(renderHtml(report, { trends: [] })).toBe(renderHtml(report));
      expect(renderHtml(report)).not.toContain('class="notice"');
      expect(renderMarkdown(report)).not.toContain("\n> ");
    }
  });

  it("open with the headline and what needs a person, each problem once", () => {
    const { md, html } = render(busyNight());
    const lines = md.split("\n");
    const text = "1 suspected bug and 2 more items need you. 3 commits audited, 1 test pull request merged. 1 commit is not finished yet.";
    expect(lines[2]).toBe(text);
    const [needs, table] = [lines.indexOf("## Needs you"), lines.indexOf("| | |")];
    expect(needs).toBeGreaterThan(2);
    expect(needs).toBeLessThan(table);
    expect(lines.slice(needs, table).join("\n").match(/2222222/g)).toHaveLength(1);
    for (const gone of ["## Suspected bugs", "## Pull requests waiting", "## Parked"]) expect(md).not.toContain(gone);
    expect(html.indexOf("</svg>")).toBeLessThan(html.indexOf("<h2>Needs you</h2>"));
    expect(html).not.toContain(text);
    expect(html.indexOf("<h2>Needs you</h2>")).toBeLessThan(html.indexOf("<table>"));
  });

  it("show what the agents used", async () => {
    const { md, slack, html } = render(busyNightWithAgents());
    const line = "4 agent runs, 7 model calls, 41k tokens, 2 used fixed rules";
    await expect(md).toMatchFileSnapshot("snapshots/agents.md");
    expect(md).toContain(`| Omega | ${line} |`);
    expect(html).toContain(`<tr><th>Omega</th><td>${line}</td></tr>`);
    expect(slack).not.toContain("Omega");
    expect(md).not.toContain("$");
  });

  it("show the triage, the briefs and the agents of a night with model answers", async () => {
    const { md, html } = render(agentNight("model"));
    await expect(md).toMatchFileSnapshot("snapshots/agents-model.md");
    await expect(html).toMatchFileSnapshot("snapshots/agents-model.html");
    const survivors = md.split("\n").filter((line) => line.startsWith("- `src/price.ts:"));
    expect(survivors).toEqual([
      "- `src/price.ts:30` `Regex` replaced with `/x/` in `2222222`: undecided: the new test failed on the current code; may break: `prices are never negative`",
      "- `src/price.ts:9` `Regex` replaced with `\"<i>\"` in `1111111`: likely equivalent (the triage agent's opinion): `the regex matches the same strings`; Tirion could not kill it",
    ]);
    expect(md).toContain("- `1111111`: model: `Fix the rounding first`\n- `2222222`: model");
    expect(md).toContain("| analyst | 2 | 2 | 0 | 0 | 4 | 25k |  |");
    expect(md).toContain("| triage | 2 | 2 | 0 | 0 | 2 | 16k |  |");
    expect(md).toContain("| reviewer | 1 | 1 | 0 | 0 | 1 | 3k |  |");
  });

  it("show the fixed rules and their reason, and no labels, when no model answered", async () => {
    const { md } = render(agentNight("rules"));
    await expect(md).toMatchFileSnapshot("snapshots/agents-rules.md");
    expect(md).toContain("- `1111111`: fixed rules (`claude reported an error`)");
    expect(md).toContain("| reviewer | 1 | 0 | 1 | 0 | 1 | 0 | `claude reported an error` |");
    expect(md).not.toMatch(/may break|likely equivalent/);
    // Counts and order are those without a triage.
    const plain = render(busyNight()).md;
    const section = (text: string): string => text.slice(text.indexOf("## Surviving mutants"), text.indexOf("## Unstable tests"));
    expect(section(md)).toBe(section(plain));
    expect(md).toContain("22 generated, 18 killed, 3 survived, 1 inconclusive");
  });

  it("count bots apart from agents, and read the author of an old ledger", () => {
    const night = busyNight().map((entry) => {
      if (entry.type !== "step" || entry.state !== "done" || !entry.key.endsWith(":intake")) return entry;
      const { author, ...rest } = entry.result as { author: string };
      // `GOOD` is an old entry of an agent, the others are new ones of bots.
      const result = author === "agent" ? { ...rest, agentAuthored: true } : { ...rest, author: "bot" };
      return { ...entry, result: result as JsonValue };
    });
    const report = buildReport(night, NIGHT);
    expect(report.commits.map(({ author }) => author)).toEqual(["agent", "bot", "unknown"]);
    const { md, html } = render(night);
    expect(md).toContain("| Commits audited | 3 (1 agent-written, 1 bot, 1 unknown), 2 with code in scope, 1 not finished yet |");
    expect(md).toContain("- `2222222` (bot) `Add discounts`");
    expect(html).toContain("<td>3 (1 agent-written, 1 bot, 1 unknown), 2 with code in scope, 1 not finished yet</td>");
    const bots = buildReport(night.filter((entry) => !("key" in entry && entry.key.startsWith("1"))), NIGHT);
    expect(renderMarkdown(bots)).not.toContain("agent-written");
  });

  it("say likely equivalent only with a verdict, and ask about a survivor that may break something", () => {
    const night = agentNight("model").map((entry) => {
      if (entry.type !== "step" || entry.state !== "done" || !entry.key.endsWith("1111111111111111111111111111111111111111:fixer")) return entry;
      const result = entry.result as { fixes: { source: string }[]; triage: { mutants: { equivalent: string; breaks: string | null }[] } };
      const attempts = { [mutantKey(mutant(9, '"<i>" '))]: 2 };
      const fixes = result.fixes.map((fix) => (fix.source === "mutator" ? { ...fix, attempts } : fix));
      const mutants = result.triage.mutants.map((each) => ({ ...each, equivalent: "no", breaks: MUST }));
      return { ...entry, result: { ...result, fixes, triage: { ...result.triage, mutants } } as unknown as JsonValue };
    });
    const { md, slack } = render(night);
    expect(md).not.toContain("likely equivalent");
    const line = "`src/price.ts:9` `Regex` replaced with `\"<i>\"` in `1111111`: Tirion tried 2 times and could not kill it; may break: `prices are never negative`";
    expect(md).toContain(`- Surviving mutant: ${line}`);
    expect(md).toContain(`- ${line}`);
    expect(md).toContain("A surviving mutant is here when it may break a scope.mustNeverBreak item");
    // The survivor of the commit with a suspected bug is not asked about twice.
    expect(md).not.toContain("Surviving mutant: `src/price.ts:30`");
    expect(slack).toContain("Surviving mutant: `src/price.ts:9` in `1111111`, may break `prices are never negative`: Tirion tried 2 times");
  });

  it("show no table, brief or labels for an old ledger", () => {
    for (const text of Object.values(render(busyNight()))) {
      expect(text).not.toMatch(/Analyst brief|Last reason|may break|likely equivalent/);
      expect(text).not.toContain("## Agents");
    }
    expect(render(busyNight()).md).toContain("does not prove that it is equivalent to the original code");
  });

  it("keep what a model wrote as short, redacted code", () => {
    const hostile = `a | b \`tick\` <script>alert(1)</script> ${TOKENS.github} ${PLAIN_SECRET} ${"x".repeat(400)}`;
    for (const answer of ["model", "rules"] as const) {
      const { md, html } = render(agentNight(answer, hostile), [PLAIN_SECRET]);
      for (const text of [md, html]) {
        expect(text).not.toContain(TOKENS.github);
        expect(text).not.toContain(PLAIN_SECRET);
        expect(text).not.toContain("x".repeat(301));
      }
      expect(html).not.toContain("<script>");
      expect(html).toContain("&lt;script&gt;");
      // In Markdown, inside code, where GitHub does not act on HTML.
      expect(md).toContain("a | b 'tick' <script>alert(1)</script> [redacted]");
      if (answer === "rules") expect(md).toContain("| `claude reported an error a \\| b 'tick' <script>");
      const rows = md.split("\n").filter((line) => line.startsWith("| "));
      // A `|` in a reason does not add a column.
      for (const row of rows) expect(row.split(/(?<!\\)\|/).length).toBeLessThanOrEqual(10);
    }
  });

  it("leave the Omega line out without agent runs", () => {
    // The evidence names each fix's `Omega step`; the line of the facts is what is left out.
    for (const text of Object.values(render(busyNight()))) expect(text).not.toMatch(/Omega(?! step)/);
  });

  it("say so on a quiet day", () => {
    for (const text of Object.values(render([]))) expect(text).toContain("Nothing merged. Nothing to audit.");
  });

  it("do not call a night quiet when commits are unfinished", () => {
    const { md } = render(busyNight().slice(0, 1));
    expect(md).toContain("| Commits audited | 0, 1 not finished yet |");
    expect(md).not.toContain("Nothing merged");
  });

  it("say when no mutant of a commit could be tested", () => {
    const { md, html } = render(nightWithCounts({ errors: 3 }));
    expect(md).toContain("No mutant of `1111111` could be tested, so nothing is known about its tests.");
    expect(html).toContain("No mutant of <code>1111111</code> could be tested, so nothing is known about its tests.");
    expect(render(nightWithCounts({ errors: 3, killed: 1 })).md).not.toContain("No mutant of");
  });

  it("say how many SonarQube issues were left out, and nothing for an old ledger without the count", () => {
    const night = (...counts: (number | undefined)[]): LedgerEntry[] =>
      counts.flatMap((leftOut, index) => {
        const sha = String(index + 1).repeat(40);
        const result = { issues: [], ...(leftOut !== undefined && { leftOut }) };
        return [entry({ type: "queued", sha }), done(`${sha}:analyst`, result), done(`${sha}:gatekeeper`, { pulls: [] })];
      });
    const { md, html } = render(night(2, undefined, 1));
    const text = "3 SonarQube issues left out by sonar.minSeverity or sonar.ignoreRules";
    expect(md.slice(md.indexOf("Limits of this report"))).toContain(text);
    expect(html).toContain(text);
    expect(render(night(1)).md).toContain("1 SonarQube issue left out by");
    expect(buildReport(night(undefined), NIGHT).issuesLeftOut).toBe(0);
    expect(render(night(undefined)).md).not.toContain("left out");
  });

  it("contain no token-like string", () => {
    const planted = [...Object.values(TOKENS), PLAIN_SECRET];
    const outputs = Object.values(render(busyNight(planted.join(" ")), [PLAIN_SECRET]));
    const tokenLike = /gh[a-z]_\w{10}|github_pat_|sq[a-z]_\w{10}|xox[a-z]-|hooks\.slack|\bsk-|AKIA|AIza|eyJ|[0-9a-f]{32}/;
    for (const text of outputs) {
      for (const secret of planted) expect(text).not.toContain(secret);
      expect(text).not.toMatch(tokenLike);
    }
    // The planted text was there.
    expect(outputs[0]).toContain("[redacted]");
  });

  it("show the evidence of each fix after the merged pull requests", () => {
    const { md, html } = render(evidenceNight());
    const lines = md.split("\n");
    expect(lines.indexOf("## Merged")).toBeLessThan(lines.indexOf("## Evidence"));
    expect(lines.indexOf("## Evidence")).toBeLessThan(lines.indexOf("## Surviving mutants"));
    expect(html.indexOf("<h2>Merged</h2>")).toBeLessThan(html.indexOf("<h2>Evidence</h2>"));
    expect(md).toContain(
      "- `5555555` tests: survivor `src/price.ts:333` -> Omega step `5555555-fixer` -> Tirion `sess_m1` -> " +
        "[#11](https://github.com/acme/shop/pull/11) -> CI passed -> gate passed -> merged: `CI and the quality gate passed, and only tests changed`",
    );
    expect(md).toContain("- 2 commits: nothing found");
    expect(html).toContain("<li><code>8888888</code> SonarQube fix: SonarQube issue <code>src/price.ts:4</code>");
  });

  it("show not recorded for an old ledger, never passed", () => {
    const { md } = render(busyNight());
    const evidence = md.slice(md.indexOf("## Evidence"), md.indexOf("## Surviving mutants"));
    expect(evidence).toContain("Tirion session not recorded -> [#1](https://github.com/acme/shop/pull/1) -> CI not recorded -> gate not recorded");
    expect(evidence).not.toContain("passed ->");
  });

  it("redact a token in a session id or a check name", () => {
    const planted = [...Object.values(TOKENS), PLAIN_SECRET];
    const outputs = Object.values(render(evidenceNight(planted.join(" ")), [PLAIN_SECRET]));
    for (const text of outputs) for (const secret of planted) expect(text).not.toContain(secret);
    expect(outputs[0]).toContain("Tirion `sess_m1 [redacted]");
    expect(outputs[0]).toContain("CI failed: `unit [redacted]");
  });

  it("keep text from outside from acting as markup", () => {
    const { md, html } = render(busyNight("<script>alert(1)</script>"));
    expect(html).not.toContain("<script");
    expect(html).not.toContain("<b>up</b>");
    expect(md).toContain("`Round prices <b>up</b> & @everyone 'now' <script>alert(1)</script>`");
    // The failure output and the reproduce line.
    expect(md.match(/```/g)).toHaveLength(4);
  });

  it("load nothing from the network in HTML", () => {
    const { html } = render(busyNight());
    expect(html).not.toMatch(/<(?:script|img|iframe|object|embed)|@import|url\(|\bsrc=/);
    expect([...html.matchAll(/<link [^>]*>/g)].map(([tag]) => tag)).toEqual(['<link rel="icon" href="data:,">']);
    expect(html).toContain('<section class="card">\n<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630"');
  });

  it("tell in Slack when there is no link", async () => {
    const message = renderSlack(buildReport(busyNight(), NIGHT), undefined);
    await expect(`${slackJson(message)}\n`).toMatchFileSnapshot("snapshots/no-link.slack.json");
    const lines = message.text.split("\n");
    expect(lines).toHaveLength(7);
    expect(lines[0]).toBe("1 suspected bug and 2 more items need you. 3 commits audited, 1 test pull request merged. 1 commit is not finished yet.");
    expect(lines.at(-1)).toContain("could not be committed");
    expect(JSON.stringify(message.blocks.at(-1))).toContain("could not be committed");
  });

  it("show the reproduce line below a suspected bug", () => {
    const { md, html } = render(busyNight());
    const line = `gh pr checkout https://github.com/acme/shop/pull/3 && ${BUG_COMMAND}`;
    const lines = md.split("\n");
    const bug = lines.findIndex((text) => text.startsWith("- Suspected bug: "));
    expect(lines.slice(bug + 1, bug + 5)).toEqual(["", "  ```sh", `  ${line}`, "  ```"]);
    expect(html).toContain(`<pre>${line.replaceAll("&", "&amp;")}</pre>`);
  });

  it("show only the checkout without a command, from an old ledger", () => {
    const { md } = render(busyNight("", null));
    expect(md).toContain("  gh pr checkout https://github.com/acme/shop/pull/3\n");
    expect(md).not.toContain("vitest");
  });

  it("show no reproduce line without a pull request", () => {
    const entries = busyNight().filter((item) => !("key" in item && item.key === `${"2".repeat(40)}:mutator:pr`));
    const { md, html } = render(entries);
    expect(md).toContain("Suspected bug: ");
    expect(md).not.toContain("gh pr checkout");
    expect(html).not.toContain("gh pr checkout");
  });

  it("show a very long reproduce line whole, in a fence longer than its backticks", () => {
    const command = `pnpm exec vitest run 'test/${"x".repeat(600)}\`\`\`\`.test.ts'`;
    const { md, html } = render(busyNight("", command));
    expect(md).toContain(`  \`\`\`\`\`sh\n  gh pr checkout https://github.com/acme/shop/pull/3 && ${command}\n  \`\`\`\`\`\n`);
    expect(html).toContain(command.replaceAll("'", "&#39;"));
  });

  it("shorten very long reasons in Markdown", () => {
    const { md } = render(busyNight("long ".repeat(400)));
    expect(Math.max(...md.split("\n").filter((line) => line.startsWith("- `3333333`")).map((line) => line.length))).toBeLessThan(600);
  });
});
