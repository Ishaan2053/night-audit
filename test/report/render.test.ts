import { describe, expect, it } from "vitest";
import type { LedgerEntry } from "../../src/ledger/entries.ts";
import { buildReport } from "../../src/report/build.ts";
import { renderHtml } from "../../src/report/html.ts";
import { renderMarkdown } from "../../src/report/markdown.ts";
import { renderSlack } from "../../src/report/slack.ts";
import { BUG_COMMAND, busyNight, busyNightWithAgents, evidenceNight, NIGHT, nightWithCounts, PLAIN_SECRET, TOKENS } from "./night-ledger.ts";

const LINK = "https://github.com/acme/shop/blob/main/reports/2026-12-18.md";

function render(entries: readonly LedgerEntry[], secrets: string[] = []) {
  const report = buildReport(entries, NIGHT, secrets);
  return { md: renderMarkdown(report), slack: renderSlack(report, LINK), html: renderHtml(report) };
}

describe("the outputs", () => {
  it.each([
    ["busy", busyNight()],
    ["quiet", []],
    ["evidence", evidenceNight()],
  ])("match the snapshots of a %s night", async (name, entries) => {
    const { md, slack, html } = render(entries);
    await expect(md).toMatchFileSnapshot(`snapshots/${name}.md`);
    await expect(`${slack}\n`).toMatchFileSnapshot(`snapshots/${name}.slack.txt`);
    await expect(html).toMatchFileSnapshot(`snapshots/${name}.html`);
  });

  it("open with the headline and what needs a person, each problem once", () => {
    const { md, html } = render(busyNight());
    const lines = md.split("\n");
    const text = "1 suspected bug and 2 more items need you. 3 commits audited, 1 fix merged. 1 commit is not finished yet.";
    expect(lines[2]).toBe(text);
    const [needs, table] = [lines.indexOf("## Needs you"), lines.indexOf("| | |")];
    expect(needs).toBeGreaterThan(2);
    expect(needs).toBeLessThan(table);
    expect(lines.slice(needs, table).join("\n").match(/2222222/g)).toHaveLength(1);
    for (const gone of ["## Suspected bugs", "## Pull requests waiting", "## Parked"]) expect(md).not.toContain(gone);
    expect(html.indexOf(`<p class="headline">${text}</p>`)).toBeLessThan(html.indexOf("<h2>Needs you</h2>"));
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

  it("leave the Omega line out without agent runs", () => {
    // The evidence names each fix's `Omega step`; the line of the facts is what is left out.
    for (const text of Object.values(render(busyNight()))) expect(text).not.toMatch(/Omega(?! step)/);
  });

  it("say so on a quiet day", () => {
    for (const text of Object.values(render([]))) expect(text).toContain("Nothing merged. Nothing to audit.");
  });

  it("do not call a night quiet when commits are unfinished", () => {
    const { md } = render(busyNight().slice(0, 1));
    expect(md).toContain("0 (0 agent-written, 0 human), 1 not finished yet");
    expect(md).not.toContain("Nothing merged");
  });

  it("say when no mutant of a commit could be tested", () => {
    const { md, html } = render(nightWithCounts({ errors: 3 }));
    expect(md).toContain("No mutant of `1111111` could be tested, so nothing is known about its tests.");
    expect(html).toContain("No mutant of <code>1111111</code> could be tested, so nothing is known about its tests.");
    expect(render(nightWithCounts({ errors: 3, killed: 1 })).md).not.toContain("No mutant of");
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
    expect(html).toContain("width: 1200px; height: 630px");
  });

  it("tell in Slack when there is no link", () => {
    const lines = renderSlack(buildReport(busyNight(), NIGHT), undefined).split("\n");
    expect(lines).toHaveLength(6);
    expect(lines.at(-1)).toContain("could not be committed");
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
