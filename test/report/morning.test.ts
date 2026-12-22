import { describe, expect, it } from "vitest";
import type { JsonValue, LedgerEntry } from "../../src/ledger/entries.ts";
import { mutantKey } from "../../src/pipeline/guardrails.ts";
import { buildReport, type ReportContext } from "../../src/report/build.ts";
import { renderHtml } from "../../src/report/html.ts";
import { renderMarkdown } from "../../src/report/markdown.ts";
import { renderSlack } from "../../src/report/slack.ts";
import { agentNight, busyNight, done, entry, mutant, NIGHT, parkedStep, pull } from "./night-ledger.ts";

const SHA = "1".repeat(40);
const USED = { minutes: 1, mutants: 1, tirionRuns: 1 };
const READY = { state: "ready", branch: "b", head: "c".repeat(40), note: "", killed: [], unkilled: [], issues: [] };
const MODEL = { name: "analyst", source: "model", calls: 1, tokens: 10 };
const RESTARTS = [{ lastSign: "2026-12-18T20:10:00.000Z", startedAt: "2026-12-18T20:12:00.000Z" }];

function render(entries: readonly LedgerEntry[], context: ReportContext = {}) {
  const report = buildReport(entries, NIGHT, [], context);
  return { report, md: renderMarkdown(report), html: renderHtml(report), slack: JSON.stringify(renderSlack(report, undefined)) };
}

/** The part of the Markdown under a heading, up to the next one or the table of facts. */
function sectionOf(md: string, title: string): string {
  const start = md.indexOf(`\n## ${title}\n`);
  if (start === -1) return "";
  const rest = md.slice(start + title.length + 5);
  return rest.slice(0, /\n(?:## |\| \| \|)/.exec(rest)?.index ?? rest.length).trim();
}

interface Parts {
  intake?: object;
  analyst?: object;
  survivors?: ReturnType<typeof mutant>[];
  fixes?: object[];
  extra?: LedgerEntry[];
}

/** One finished commit. */
function commit({ intake = {}, analyst = {}, survivors = [], fixes = [], extra = [] }: Parts = {}, sha = SHA): LedgerEntry[] {
  const counts = { killed: 1, survived: survivors.length, flakyKills: 0, errors: 0, unattributed: 0 };
  return [
    entry({ type: "queued", sha }),
    done(`${sha}:intake`, { subject: "Add units (#7)", author: "human", base: "b", files: [], ...intake }),
    done(`${sha}:analyst`, { issues: [], ...analyst }),
    done(`${sha}:mutator`, { baseline: { flaky: [], failing: [] }, counts, survivors, skipped: [], used: USED }),
    done(`${sha}:fixer`, { fixes, used: USED }),
    ...extra,
    done(`${sha}:gatekeeper`, { pulls: [] }),
  ];
}

function merged(source: string, number: number, sha = SHA): LedgerEntry[] {
  return [done(`${sha}:${source}:pr`, pull(number)), done(`${sha}:${source}:merge`, { number })];
}

function issue(line: number | undefined, rule = "typescript:S1"): object {
  return { key: `k${String(line)}`, rule, message: "m", severity: "MAJOR", type: "BUG", path: "src/a.ts", related: [], ...(line !== undefined && { lines: { start: line, end: line } }) };
}

function brief(sonarCalls?: object[]): object {
  return { brief: { use: MODEL, summary: "look here", priorities: [], testGaps: [], duplication: [], ...(sonarCalls !== undefined && { sonarCalls }) }, agents: [MODEL] };
}

function coverage(answered: boolean, path: string | undefined = "src/a.ts"): object {
  return { tool: "sonar_coverage", remote: "get_file_coverage_details", answered, durationMs: 1, ...(path !== "" && { path }) };
}

describe("Merged", () => {
  const link = "[#6](https://github.com/acme/shop/pull/6)";
  const tests = (killed: object[], more: object = {}): LedgerEntry[] =>
    commit({ fixes: [{ source: "mutator", ...READY, killed, ...more }], extra: merged("mutator", 6) });

  it("says what the tests protect, then the link", () => {
    const { md, html } = render(tests([mutant(333)]));
    expect(sectionOf(md, "Merged")).toBe(`- \`Add units (#7)\`: 1 change at \`src/price.ts:333\` that no test noticed is now caught. ${link}`);
    expect(html).toContain(
      '<li><code>Add units (#7)</code>: 1 change at <code>src/price.ts:333</code> that no test noticed is now caught. <a href="https://github.com/acme/shop/pull/6">#6</a></li>',
    );
  });

  it("names at most three places, each once", () => {
    const { md } = render(tests([1, 1, 2, 3, 4, 5].map((line) => mutant(line))));
    expect(sectionOf(md, "Merged")).toContain("6 changes at `src/price.ts:1`, `src/price.ts:2`, `src/price.ts:3` +2 more that no test noticed are now caught.");
  });

  it("names the issues of a SonarQube fix, and does not call them fixed", () => {
    const fix = { source: "analyst", ...READY, issues: [issue(4), issue(undefined, "typescript:S2"), issue(6), issue(7)] };
    const { md } = render(commit({ fixes: [fix], extra: merged("analyst", 6) }));
    expect(sectionOf(md, "Merged")).toBe(
      `- \`Add units (#7)\`: a fix for 4 SonarQube issues: \`typescript:S1\` at \`src/a.ts:4\`, \`typescript:S2\` at \`src/a.ts\`, \`typescript:S1\` at \`src/a.ts:6\` +1 more. ${link}`,
    );
  });

  it("shows an objection and a repair, and leaves an approval and the reason to the evidence", () => {
    const review = (state: string): object => ({ review: { state, reason: "said so", rounds: 1, use: MODEL } });
    const approved = render(tests([mutant(3)], review("approved"))).md;
    expect(sectionOf(approved, "Merged")).not.toContain("said so");
    expect(sectionOf(approved, "Evidence")).toContain("second agent: `approved: said so`");
    const repair = done(`${SHA}:mutator:repair`, { state: "fixed", head: "e", first: "CI is not green", used: USED });
    const objected = render([repair, ...tests([mutant(3)], review("objected"))]).md;
    expect(sectionOf(objected, "Merged")).toContain(
      `${link}; repair: \`repaired once after: CI is not green\`; second agent: \`objected: said so (of the version before the repair)\``,
    );
  });

  it("guesses nothing for an older ledger without the mutants", () => {
    const old = render(commit({ intake: { subject: "" }, fixes: [{ source: "mutator", ...READY, killed: undefined, issues: undefined }], extra: merged("mutator", 6) }));
    expect(sectionOf(old.md, "Merged")).toBe(`- \`1111111\`: tests merged. ${link}`);
  });
});

describe("Commits audited", () => {
  const other = "2".repeat(40);
  const files = [{ path: "src/a.ts", ranges: [{ start: 1, end: 2 }] }];

  it("says how many had code to check, also in Slack", () => {
    const noLines = { files: [{ path: "src/a.ts", ranges: [] }] };
    const { md, html, slack } = render([...commit({ intake: { files } }), ...commit({ intake: noLines }, other)]);
    for (const text of [md, html, slack]) expect(text).toContain("2 (2 human), 1 with code in scope");
  });

  it("leaves it out when an older ledger does not name the files, or no commit was read", () => {
    expect(render([...commit({ intake: { files } }), ...commit({ intake: { files: undefined } }, other)]).md).not.toContain("with code in scope");
    expect(render([entry({ type: "queued", sha: SHA }), parkedStep(`${SHA}:intake`, "gone")]).md).not.toContain("with code in scope");
  });
});

describe("What went wrong", () => {
  it("is left out when nothing went wrong, and on a quiet night", () => {
    const calm = commit({ analyst: brief([coverage(true)]) });
    for (const entries of [calm, busyNight(), []]) {
      const { md, html } = render(entries);
      expect(md).not.toContain("What went wrong");
      expect(html).not.toContain("What went wrong");
    }
    expect(render([], { restarts: RESTARTS }).md).toContain("Nothing merged. Nothing to audit.");
  });

  it("tells of a kill with both times, right after Merged and before the facts", () => {
    const { md, html } = render(busyNight(), { restarts: [{ lastSign: "2026-12-18T02:00:00.000Z", startedAt: "2026-12-18T19:00:00.000Z" }, ...RESTARTS] });
    expect(sectionOf(md, "What went wrong")).toBe(
      "- The run was killed (last sign of life at 2026-12-18 02:00:00) and continued at 19:00.\n" +
        "- The run was killed (last sign of life at 20:10) and continued at 20:12.",
    );
    for (const [text, headings] of [
      [md, ["## Needs you", "## Merged", "## What went wrong", "| Commits audited", "## Evidence"]],
      [html, ["<h2>Needs you</h2>", "<h2>Merged</h2>", "<h2>What went wrong</h2>", "<table>", "<h2>Evidence</h2>"]],
    ] as const) {
      const places = headings.map((heading) => text.indexOf(heading));
      expect(places).not.toContain(-1);
      expect(places).toEqual(places.toSorted((a, b) => a - b));
    }
  });

  it("counts the mutants that Tirion tried, not those of an older ledger without attempts", () => {
    const survivors = [mutant(1), mutant(2), mutant(3)];
    const fix = { source: "mutator", state: "none", reason: "unkilled" };
    const attempts = { [mutantKey(mutant(1))]: 2, [mutantKey(mutant(2))]: 1 };
    expect(sectionOf(render(commit({ survivors, fixes: [{ ...fix, attempts }] })).md, "What went wrong")).toBe("- Tirion could not kill 2 mutants: see Surviving mutants.");
    expect(render(commit({ survivors, fixes: [fix] })).md).not.toContain("What went wrong");
  });

  it("counts the commits whose coverage could not be read", () => {
    const commits = [
      brief([coverage(false), coverage(false)]),
      // Read at the second try, asked without a changed file, and an older ledger.
      brief([coverage(false), coverage(true)]),
      brief([coverage(false, "")]),
      brief(),
    ].flatMap((analyst, index) => commit({ analyst }, String(index + 1).repeat(40)));
    const { report, md } = render(commits);
    expect(report.coverageFailed).toBe(1);
    expect(sectionOf(md, "What went wrong")).toBe("- SonarQube's coverage could not be read for 1 commit.");
  });

  it("names the agents that fell back to the fixed rules", () => {
    expect(sectionOf(render(agentNight("rules")).md, "What went wrong")).toBe(
      "- Agents without an answer, so that the fixed rules decided: analyst 2 times, triage 2 times, reviewer 1 time.",
    );
    expect(sectionOf(render(agentNight("model")).md, "What went wrong")).toBe("");
  });

  it("tells of a wait for the model provider only when the commit does not need a person any more", () => {
    const reason = "the model provider has refused since 2026-12-18T14:00:00.000Z: plan limit";
    const waited = [entry({ type: "queued", sha: SHA }), parkedStep(`${SHA}:fixer`, reason)];
    const parked = render(waited).md;
    expect(sectionOf(parked, "Needs you")).toContain("plan limit");
    expect(parked).not.toContain("What went wrong");
    const { md, html } = render([...waited, entry({ type: "retry", sha: SHA, from: "intake" }), ...commit()]);
    expect(sectionOf(md, "What went wrong")).toBe("- The model provider refused, such as at a plan limit, from 14:00 to 20:00 during `1111111`.");
    expect(html).toContain("from 14:00 to 20:00 during <code>1111111</code>.</li>");
    const unreadable = parkedStep(`${SHA}:fixer`, "the model provider has refused since then");
    expect(render([entry({ type: "queued", sha: SHA }), unreadable, entry({ type: "retry", sha: SHA, from: "intake" }), ...commit()]).md).not.toContain("What went wrong");
  });
});

describe("less noise", () => {
  it("lists only briefs with a finding and counts the others", () => {
    const [second, third] = ["2".repeat(40), "3".repeat(40)];
    const withIssue = { ...brief(), issues: [issue(4)] };
    const { md } = render([...commit({ analyst: brief() }), ...commit({ analyst: withIssue }, second), ...commit({ analyst: brief(), survivors: [mutant(1)] }, third)]);
    const shown = sectionOf(md, "Analyst brief").split("\n").filter((line) => line.startsWith("- "));
    expect(shown).toEqual([
      "- `2222222`: model: `look here`",
      "- `3333333`: model: `look here`",
      "- 1 other commit had nothing to advise on: no SonarQube issue and no surviving mutant was found.",
    ]);
    expect(sectionOf(render(commit({ analyst: brief() })).md, "Analyst brief")).toContain("- 1 commit had nothing to advise on");
  });

  it("leaves out the agents that did not run", () => {
    const { md, html } = render(commit({ analyst: brief() }));
    expect(md).toContain("| analyst | 1 |");
    for (const text of [md, html]) expect(text).not.toMatch(/repair-brief|triage/);
  });

  it("folds the commits, and nothing in a subject ends the fold", () => {
    const subject = "</details> `</summary>`\n\n</details><script>alert(1)</script>";
    const { md, html } = render(commit({ intake: { subject } }));
    expect(sectionOf(md, "Commits")).toBe(
      "<details>\n<summary>1 commit</summary>\n\n- `1111111` (human) `</details> '</summary>' </details><script>alert(1)</script>`\n\n</details>",
    );
    const list = html.slice(html.indexOf("<h2>Commits</h2>"));
    expect(list).toContain("<h2>Commits</h2>\n<details>\n<summary>1 commit</summary>\n<ul>");
    expect(list.match(/<\/details>/g)).toHaveLength(1);
    expect(list).not.toContain("<script>");
  });
});

describe("a suspected bug", () => {
  it("shows the test and not the runner", () => {
    const tree = "/home/ann/shop/.nightaudit/worktrees/2222222-mutator";
    const output = `Error: STACK_TRACE_ERROR\n    at task (file://${tree}/node_modules/@vitest/runner/dist/index.js:1:2)\n    at ${tree}/test/price.test.ts:3:4`;
    const night = busyNight().map((each) => {
      if (each.type !== "step" || each.state !== "done" || !each.key.startsWith("2") || !each.key.endsWith(":fixer")) return each;
      const result = each.result as unknown as { fixes: { failures?: object[] }[] };
      const fixes = result.fixes.map((fix) => (fix.failures === undefined ? fix : { ...fix, failures: fix.failures.map((failure) => ({ ...failure, output })) }));
      return { ...each, result: { ...result, fixes } as unknown as JsonValue };
    });
    const { md, html } = render(night);
    expect(md).toContain("  ```text\n  the test runner gave no message\n      at test/price.test.ts:3:4\n  ```");
    expect(html).toContain("<pre>the test runner gave no message\n    at test/price.test.ts:3:4</pre>");
    for (const text of [md, html]) expect(text).not.toMatch(/STACK_TRACE_ERROR|node_modules|\/home\/ann/);
  });
});
