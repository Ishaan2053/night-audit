import { describe, expect, it } from "vitest";
import type { LedgerEntry } from "../../src/ledger/entries.ts";
import { buildReport, type NightReport } from "../../src/report/build.ts";
import { finishedCommits, isNight, nightOf } from "../../src/report/night.ts";
import { nightsToReport, unreportedNights } from "../../src/report/publish.ts";
import { createRedactor, redactEntry } from "../../src/report/redact.ts";
import { BUG_COMMAND, busyNight, busyNightWithAgents, done, entry, evidenceNight, mutant, NIGHT, nightWithCounts, parkedStep, pull, TOKENS } from "./night-ledger.ts";

describe("buildReport", () => {
  it("adds up a night", () => {
    const report = buildReport(busyNight(), NIGHT);
    expect(report).toMatchObject({
      commits: [
        { sha: "1111111", author: "agent" },
        { sha: "2222222", author: "human" },
        { sha: "3333333", author: "unknown" },
      ],
      queued: 1,
      mutants: { generated: 22, killed: 18, survived: 3, inconclusive: 1, unattributed: 1, killedByNewTests: 1 },
      skippedLines: 5,
      issues: { found: 1, confirmed: 0, waiting: 1, before: { closed: 0, open: 0 } },
      openIssues: [],
      hotspots: [],
      pulls: [{ number: 1, state: "merged" }, { number: 2, state: "waiting" }, { number: 3, state: "suspected-bug" }],
      bugs: [{ sha: "2222222", pull: pull(3) }],
      parked: [{ sha: "2222222", stage: "gatekeeper" }, { sha: "3333333", stage: "intake" }],
      used: { mutants: 22, tirionRuns: 3 },
    });
    expect(report.survivors.map(({ commit, line }) => [commit, line])).toEqual([["1111111", 9], ["2222222", 30]]);
  });

  it("has the reproduce command of a suspected bug, and loads an old entry without one", () => {
    expect(buildReport(busyNight(), NIGHT).bugs).toEqual([expect.objectContaining({ command: BUG_COMMAND })]);
    const [bug] = buildReport(busyNight("", null), NIGHT).bugs;
    expect(bug).toMatchObject({ file: "test/price.test.ts", pull: pull(3) });
    expect(bug).not.toHaveProperty("command");
  });

  it("has the repairs of pull requests, and the budget after the last one", () => {
    const entries = busyNight();
    const keys = entries.flatMap((item) => ("key" in item ? [item.key] : []));
    const good = keys.find((key) => key.endsWith(":analyst:pr"))?.split(":")[0] ?? "";
    const used = { minutes: 9, mutants: 22, tirionRuns: 5 };
    const repairs = [
      done(`${good}:mutator:repair`, { state: "fixed", head: "e".repeat(40), first: "CI is not green", used: { ...used, tirionRuns: 4 } }),
      done(`${good}:analyst:repair`, { state: "refused", reason: "Tirion changed nothing", first: "CI is not green", used }),
    ];
    const report = buildReport([...repairs, ...entries], NIGHT);
    expect(report.pulls).toMatchObject([
      { number: 1, repair: "repaired once after: CI is not green" },
      { number: 2, repair: "one repair was tried: Tirion changed nothing" },
      { number: 3 },
    ]);
    expect(report.pulls[2]).not.toHaveProperty("repair");
    expect(report.used.tirionRuns).toBe(buildReport(entries, NIGHT).used.tirionRuns + 3);
  });

  it.each([
    [{ errors: 3 }, ["1111111"]],
    [{}, []],
    [{ errors: 3, killed: 1 }, []],
    [{ errors: 3, survived: 1 }, []],
    [{ errors: 3, flakyKills: 1 }, []],
  ])("lists a commit as untested when it has only errors: %o", (counts, untested) => {
    expect(buildReport(nightWithCounts(counts), NIGHT).untested).toEqual(untested);
  });

  it("is the same with and without the evidence of fixes and pull requests", () => {
    const evidence = { checks: [{ name: "test", state: "passed" }], gate: { status: "passed", conditions: [] } };
    let added = 0;
    const extend = (result: unknown, list: string, fields: object): object => {
      added += 1;
      const items = (result as Record<string, object[]>)[list] ?? [];
      return { ...(result as object), [list]: items.map((item) => ({ ...item, ...fields })) };
    };
    const entries = busyNight().map((old) => {
      if (old.type !== "step" || old.state !== "done") return old;
      if (old.key.endsWith(":fixer")) return done(old.key, extend(old.result, "fixes", { sessions: ["sess_1"] }), old.at);
      return old.key.endsWith(":gatekeeper") ? done(old.key, extend(old.result, "pulls", evidence), old.at) : old;
    });
    expect(added).toBe(3);
    const withoutChains = (report: NightReport): object => ({ ...report, chains: undefined });
    expect(withoutChains(buildReport(entries, NIGHT))).toEqual(withoutChains(buildReport(busyNight(), NIGHT)));
  });

  it("says CI ran no check when every check was skipped, and not that it passed", () => {
    const skipped = JSON.parse(JSON.stringify(evidenceNight()).replaceAll('"state":"passed"', '"state":"skipped"')) as LedgerEntry[];
    const labels = buildReport(skipped, NIGHT).chains.items.flatMap(({ links }) => links.map(({ label }) => label));
    expect(labels).toContain("CI ran no check");
    expect(labels).not.toContain("CI passed");
    expect(labels).toContain("CI failed:");
  });

  it.each(["model", "rules"] as const)("shows a repair brief of the %s in the chain and the Agents table", (source) => {
    const use = { name: "repair-brief", source, calls: 1, tokens: source === "model" ? 70 : 0 };
    const brief = { use, cause: "", steps: [], issueKeys: [], sonarCalls: [] };
    const entries = evidenceNight().map((item) =>
      item.type === "effect" && item.state === "done" && item.key.endsWith(":analyst:repair") ? { ...item, result: { ...(item.result as object), brief } } : item,
    ) as LedgerEntry[];
    const report = buildReport(entries, NIGHT);
    const labels = report.chains.items[1]?.links.map(({ label }) => label);
    expect(labels).toEqual(["SonarQube issues", "Omega step", "Tirion", "#12", `repair brief: ${source}`, "repaired once", "CI passed", "gate passed", "waiting:"]);
    expect(report.agentRows.find(({ name }) => name === "repair-brief")).toMatchObject({ commits: 1, [source]: 1, calls: 1 });
    expect(report.agents).toMatchObject({ runs: 1, calls: 1 });
  });

  it("has one evidence chain per fix with a finding, in the order of the commits", () => {
    const { chains } = buildReport(evidenceNight(), NIGHT);
    const labels = chains.items.map(({ sha, source, links }) => [sha, source, links.map(({ label }) => label)]);
    expect(labels).toEqual([
      ["5555555", "mutator", ["survivor", "Omega step", "Tirion", "#11", "CI passed", "gate passed", "merged:"]],
      ["5555555", "analyst", ["SonarQube issues", "Omega step", "Tirion", "#12", "repaired once", "CI passed", "gate passed", "waiting:"]],
      ["6666666", "mutator", ["survivor", "Omega step", "Tirion", "#13", "suspected bug, waits for you"]],
      ["7777777", "mutator", ["survivors", "Omega step", "Tirion", "Tirion found nothing it could change:"]],
      ["8888888", "analyst", ["SonarQube issue", "Omega step", "Tirion", "#14", "CI passed", "gate failed", "parked:"]],
      ["9999999", "mutator", ["survivor", "Omega step", "Tirion", "#15", "one repair tried", "CI failed:", "gate not asked", "parked:"]],
      ["ddddddd", undefined, ["parked at mutator:"]],
    ]);
    expect(chains.nothingFound).toBe(2);
    expect(chains.items[1]?.links[0]).toEqual({ label: "SonarQube issues", values: ["src/price.ts:4"], more: 4 });
    expect(chains.items[1]?.links[2]).toEqual({ label: "Tirion", values: ["sess_a1", "sess_a2"] });
    expect(chains.items[3]?.links[0]).toEqual({ label: "survivors", values: ["src/price.ts:5", "src/price.ts:6"] });
    expect(chains.items[5]?.links[5]).toEqual({ label: "CI failed:", values: ["unit"] });
  });

  it("says why a chain ends in an old ledger, and does not throw", () => {
    const { chains } = buildReport(busyNight(), NIGHT);
    expect(chains.items.map(({ links }) => links.at(-1)?.label)).toEqual(["merged:", "waiting:", "suspected bug, waits for you", "parked at intake:"]);
    expect(chains.items[0]?.links.map(({ label }) => label)).toEqual([
      "survivors",
      "Omega step",
      "Tirion session not recorded",
      "#1",
      "CI not recorded",
      "gate not recorded",
      "merged:",
    ]);
    expect(chains.nothingFound).toBe(0);
  });

  it("ends a chain without a pull request at the parked Gatekeeper, or says it is not recorded", () => {
    const ready = { state: "ready", branch: "b", head: "h", note: "", killed: [], unkilled: [], issues: [] };
    const start = [
      entry({ type: "queued", sha: "a" }),
      done("a:mutator", { baseline: { flaky: [], failing: [] }, counts: {}, survivors: [mutant(1)], skipped: [], used: {} }),
      done("a:fixer", { fixes: [{ source: "mutator", ...ready }], used: { minutes: 1, mutants: 1, tirionRuns: 1 } }),
    ];
    const last = (entries: LedgerEntry[]) => buildReport(entries, NIGHT).chains.items[0]?.links.at(-1);
    expect(last([...start, parkedStep("a:gatekeeper", "push failed")])).toEqual({ label: "parked:", values: ["push failed"] });
    expect(last([...start, done("a:gatekeeper", { pulls: [] })])).toEqual({ label: "pull request not recorded" });
    expect(last([...start, done("a:mutator:pr", pull(1)), done("a:gatekeeper", { pulls: [] })])).toEqual({ label: "decision not recorded" });
    const parked = [...start, done("a:mutator:pr", pull(1)), parkedStep("a:gatekeeper", "timed out")];
    expect(last(parked)).toEqual({ label: "parked:", values: ["timed out"] });
  });

  it("counts the Analyst's calls of the SonarQube MCP server per commit", () => {
    const ready = { state: "ready", branch: "b", head: "h", note: "", killed: [], unkilled: [], issues: [] };
    const call = { tool: "sonar_rule", remote: "show_rule", answered: true, durationMs: 1 };
    const brief = (sonarCalls?: object[]) => ({
      use: { name: "analyst", source: "model", calls: 1, tokens: 1 }, summary: "", priorities: [], testGaps: [], duplication: [],
      ...(sonarCalls && { sonarCalls }),
    });
    const night = (analyst: object) => [
      entry({ type: "queued", sha: "a" }),
      done("a:analyst", analyst),
      done("a:mutator", { baseline: { flaky: [], failing: [] }, counts: {}, survivors: [mutant(1)], skipped: [], used: {} }),
      done("a:fixer", { fixes: [{ source: "mutator", ...ready }], used: { minutes: 1, mutants: 1, tirionRuns: 1 } }),
      done("a:gatekeeper", { pulls: [] }),
    ];
    const second = (analyst: object) => buildReport(night(analyst), NIGHT).chains.items[0]?.links[1]?.label;
    expect(second({ issues: [], brief: brief([call, call, { ...call, answered: false }]) })).toBe("SonarQube MCP: 3 calls");
    expect(second({ issues: [], brief: brief([call]) })).toBe("SonarQube MCP: 1 call");
    expect(second({ issues: [], brief: brief([]) })).toBe("SonarQube MCP: 0 calls");
    // Without agents there is no brief; an older ledger did not record the calls.
    expect(second({ issues: [] })).toBe("Omega step");
    expect(second({ issues: [], brief: brief() })).toBe("Omega step");
  });

  it("has a commit in the night in which it finished, and ignores later entries", () => {
    const next = "2026-12-19T20:00:00.000Z";
    const entries = [...busyNight(), parkedStep(`${"4".repeat(40)}:analyst`, "no analysis", next)];
    expect(buildReport(entries, NIGHT)).toEqual(buildReport(busyNight(), NIGHT));
    expect(buildReport(entries, "2026-12-19")).toMatchObject({ commits: [{ sha: "4444444" }], queued: 0, pulls: [] });
    expect(buildReport(entries, "2026-12-17")).toMatchObject({ commits: [], queued: 0 });
  });

  it("has a retried commit in the night of its last finish, and still parked in the first one", () => {
    const [next, failed] = ["2026-12-19T20:00:00.000Z", "3".repeat(40)];
    const entries = [
      ...busyNight(),
      entry({ type: "retry", sha: failed, from: "intake" }, next),
      entry({ type: "step", key: `${failed}:gatekeeper`, state: "started" }, next),
      done(`${failed}:gatekeeper`, { pulls: [] }, next),
    ];
    expect(buildReport(entries, NIGHT)).toEqual(buildReport(busyNight(), NIGHT));
    expect(buildReport(entries, NIGHT).parked).toContainEqual(expect.objectContaining({ sha: "3333333", stage: "intake" }));
    expect(buildReport(entries, "2026-12-19")).toMatchObject({ commits: [{ sha: "3333333" }], parked: [] });
  });

  it("finds a merge of a commit that was parked afterwards, and a fix without a pull request", () => {
    const ready = { state: "ready", branch: "b", head: "h", note: "", killed: [mutant(1)], unkilled: [], issues: [] };
    const fixer = { fixes: [{ source: "mutator", ...ready }], used: { minutes: 1, mutants: 1, tirionRuns: 1 } };
    const counts = { killed: 0, survived: 1, flakyKills: 0, errors: 0, unattributed: 0 };
    const mutator = { baseline: { flaky: [], failing: [] }, counts, survivors: [mutant(1)], skipped: [], used: fixer.used };
    const start = [entry({ type: "queued", sha: "a" }), done("a:mutator", mutator), done("a:fixer", fixer)];
    const end = parkedStep("a:gatekeeper", "the second fix failed");
    expect(buildReport([...start, end], NIGHT)).toMatchObject({ pulls: [], survivors: [{ line: 1 }], mutants: { killedByNewTests: 0 } });
    const merged = [...start, done("a:mutator:pr", pull(1)), done("a:mutator:merge", { number: 1, mergeCommit: "m" }), end];
    expect(buildReport(merged, NIGHT)).toMatchObject({ pulls: [{ state: "merged", reason: "merged before the commit was parked" }], survivors: [] });
    expect(buildReport([...start, done("a:mutator:pr", pull(1)), end], NIGHT)).toMatchObject({ pulls: [{ state: "waiting", reason: "the commit is parked" }] });
  });
});

describe("the agents of a night", () => {
  it("are summed over the Analyst and the Fixer", () => {
    expect(buildReport(busyNightWithAgents(), NIGHT).agents).toEqual({ runs: 4, calls: 7, tokens: 41_200, rules: 2 });
  });

  it("are none in older ledgers", () => {
    expect(buildReport(busyNight(), NIGHT).agents).toEqual({ runs: 0, calls: 0, tokens: 0, rules: 0 });
  });
});

describe("nights", () => {
  it("last from noon to noon in local time", () => {
    const nights = [new Date(2026, 11, 18, 12), new Date(2026, 11, 18, 23, 59), new Date(2026, 11, 19, 11, 59), new Date(2027, 0, 1, 6)];
    expect(nights.map(nightOf)).toEqual([NIGHT, NIGHT, NIGHT, "2026-12-31"]);
  });

  it("are valid dates", () => {
    expect(["2026-12-18", "2026-02-30", "2026-13-01", "18.12.2026", "2026-12-18x"].map(isNight)).toEqual([true, false, false, false, false]);
  });

  it("count queued commits only, once", () => {
    const entries = [entry({ type: "queued", sha: "a" }), parkedStep("a:analyst", "x"), done("a:gatekeeper", {}), parkedStep("batch-a:reporter", "y")];
    expect([...finishedCommits(entries)]).toEqual([["a", { night: NIGHT, index: 1 }]]);
  });

  it("are reported when a commit finished after their last report", () => {
    const [first, second] = ["2026-12-18T20:00:00.000Z", "2026-12-19T20:00:00.000Z"];
    const now = new Date("2026-12-20T20:00:00Z");
    const finish = (sha: string, at: string) => [entry({ type: "queued", sha }, at), parkedStep(`${sha}:intake`, "x", at)];
    const report = (night: string) => done(`night-${night}:reporter:report-abc`, { commit: "c" }, second);
    const both = [...finish("a", first), ...finish("b", second)];
    expect(nightsToReport([], now)).toEqual(["2026-12-20"]);
    expect(nightsToReport(both, now)).toEqual([NIGHT, "2026-12-19"]);
    expect(nightsToReport([...both, report(NIGHT)], now)).toEqual(["2026-12-19"]);
    expect(nightsToReport([...both, report(NIGHT), report("2026-12-19")], now)).toEqual(["2026-12-20"]);
    expect(unreportedNights(both)).toEqual([NIGHT, "2026-12-19"]);
    expect(unreportedNights([...both, report(NIGHT), report("2026-12-19")])).toEqual([]);
  });
});

describe("redactEntry", () => {
  const redact = createRedactor([]);
  const text = `got ${TOKENS.github}`;
  const step = { type: "step", key: "a:fixer" } as const;

  it("removes a token from the reason and the result of a failed step", () => {
    const parked = entry({ ...step, state: "parked", reason: text, cause: "machine", result: { output: [text], count: 1 } });
    const clean = { reason: "got [redacted]", cause: "machine", result: { output: ["got [redacted]"], count: 1 } };
    expect(redactEntry(parked, redact)).toEqual({ ...parked, ...clean });
    const retrying = entry({ ...step, state: "retrying", reason: text });
    expect(redactEntry(retrying, redact)).toEqual({ ...retrying, reason: "got [redacted]" });
  });

  it("adds no result to a parked step without one, and leaves a retry as it is", () => {
    expect(redactEntry(parkedStep("a:fixer", text), redact)).not.toHaveProperty("result");
    const retry = entry({ type: "retry", sha: "a", from: "fixer" });
    expect(redactEntry(retry, redact)).toEqual(retry);
  });
});

describe("createRedactor", () => {
  const redact = createRedactor([undefined, "short", "my own secret"]);

  it.each(Object.entries(TOKENS))("removes a token of the kind %s", (_kind, token) => {
    expect(redact(`before ${token} after`)).toMatch(/^before (?:\[redacted\]|[0-9a-f]{7}) after$/);
  });

  it.each([
    ["Authorization: Basic dXNlcjpwYXNz", "Authorization: Basic [redacted]"],
    ["got Bearer abcdefghijklmnop1234", "got Bearer [redacted]"],
    ['{"api_key":"abcdefgh1234"}', '{"api_key":"[redacted]"}'],
    ["SONAR_TOKEN=abcdefgh1234 set", "SONAR_TOKEN=[redacted] set"],
    ["https://me:pass@example.com/x", "https://[redacted]@example.com/x"],
    ["this is my own secret.", "this is [redacted]."],
    [`commit ${"ab12".repeat(10)}`, "commit ab12ab1"],
  ])("removes the secret in %s", (text, expected) => {
    expect(redact(text)).toBe(expected);
  });

  it("removes a private key, also when its end is cut off", () => {
    const begin = ["-----BEGIN RSA", "PRIVATE KEY-----"].join(" ");
    expect(redact(`key ${begin}\nMIIabc\nMIIdef`)).toBe("key [redacted]");
  });

  it("leaves ordinary text alone", () => {
    const text = "short: npm_config_minimum_release_age, task-runner-configuration, src/a.ts:3 at https://github.com/acme/shop/pull/3";
    expect(redact(text)).toBe(text);
  });
});
