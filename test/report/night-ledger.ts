import type { Mutant } from "../../src/adapters/types.ts";
import type { LedgerEntry, LedgerEvent, JsonValue } from "../../src/ledger/entries.ts";
import { mutantKey } from "../../src/pipeline/guardrails.ts";
import type { SonarIssue } from "../../src/sonar/issues.ts";

export const NIGHT = "2026-12-18";
export const AT = "2026-12-18T20:00:00.000Z";

/** Put together here, so that no scanner takes this file for a leak. */
export const TOKENS = {
  github: `ghp_${"a1B2".repeat(9)}`,
  githubFine: `github_pat_${"a1B2_".repeat(8)}`,
  sonar: `sqp_${"0a1b".repeat(10)}`,
  oldSonar: "0a1b2c3d4e".repeat(4),
  slack: `xoxb-${"1234-".repeat(4)}abcd`,
  webhook: `https://hooks.slack.com/services/T000/B000/${"xYz1".repeat(6)}`,
  model: `sk-ant-${"a1B2-".repeat(6)}`,
  aws: `AKIA${"A1B2".repeat(4)}`,
  google: `AIza${"a1B2-".repeat(7)}`,
  jwt: `eyJ${"a1B2".repeat(5)}.${"c3D4".repeat(5)}.${"e5F6".repeat(5)}`,
} as const;

/** A secret without a known form. Only its value gives it away. */
export const PLAIN_SECRET = "correct-horse-battery";

export function entry(event: LedgerEvent, at = AT): LedgerEntry {
  return { at, ...event };
}

export function done(key: string, result: unknown, at = AT): LedgerEntry {
  return entry({ type: key.split(":").length === 2 ? "step" : "effect", key, state: "done", result: result as JsonValue }, at);
}

export function parkedStep(key: string, reason: string, at = AT): LedgerEntry {
  return entry({ type: "step", key, state: "parked", reason }, at);
}

export function mutant(line: number, replacement = "/x/"): Mutant {
  return { file: "src/price.ts", line, mutator: "Regex", status: "survived", replacement, killedBy: [] };
}

function issue(message: string): SonarIssue {
  const lines = { start: 4, end: 4 };
  return { key: "i1", rule: "typescript:S1", message, severity: "MAJOR", type: "CODE_SMELL", path: "src/price.ts", lines, related: [] };
}

export function pull(number: number): { number: number; url: string } {
  return { number, url: `https://github.com/acme/shop/pull/${String(number)}` };
}

const intake = (subject: string, agent: boolean) => ({ subject, author: agent ? "agent" : "human", base: "b".repeat(40), files: [] });
/** One file with changed lines in scope. */
const CODE = { files: [{ path: "src/price.ts", ranges: [{ start: 3, end: 30 }] }] };
const used = (minutes: number, mutants: number, tirionRuns: number) => ({ minutes, mutants, tirionRuns });
const NO_FIX = { state: "none", reason: "nothing to fix" };

function mutation(counts: Record<string, number>, survivors: Mutant[], extra: object = {}) {
  const zero = { killed: 0, survived: 0, flakyKills: 0, errors: 0, unattributed: 0 };
  return { baseline: { flaky: [], failing: [] }, counts: { ...zero, ...counts }, survivors, skipped: [], used: used(3.2, 17, 0), ...extra };
}

const [GOOD, BUG, FAILED, OPEN] = ["1", "2", "3", "4"].map((digit) => digit.repeat(40)) as [string, string, string, string];

/** A night with one finished commit, whose mutants have these results. */
export function nightWithCounts(counts: Record<string, number>): LedgerEntry[] {
  return [
    entry({ type: "queued", sha: GOOD }),
    done(`${GOOD}:intake`, intake("Add units", false)),
    done(`${GOOD}:mutator`, mutation(counts, [])),
    done(`${GOOD}:gatekeeper`, { pulls: [] }),
  ];
}

const AGENT_USES: Record<string, object[]> = {
  [`${GOOD}:analyst`]: [{ name: "analyst", source: "model", calls: 2, tokens: 12_400 }],
  [`${GOOD}:fixer`]: [{ name: "triage", source: "model", calls: 3, tokens: 21_000 }],
  [`${BUG}:analyst`]: [{ name: "analyst", source: "rules", calls: 2, tokens: 7800, reason: "claude reported an error" }],
  [`${BUG}:fixer`]: [{ name: "triage", source: "rules", calls: 0, tokens: 0, reason: "the limit of 12 model calls for this commit is reached" }],
};

/** The busy night, with agent runs in the results of the Analyst and the Fixer. */
export function busyNightWithAgents(): LedgerEntry[] {
  return busyNight().map((entry) => {
    if (entry.type !== "step" || entry.state !== "done") return entry;
    const agents = AGENT_USES[entry.key];
    if (agents === undefined) return entry;
    return { ...entry, result: { ...(entry.result as object), agents } as JsonValue };
  });
}

/** The `mustNeverBreak` item that the triage names. */
export const MUST = "prices are never negative";

/**
 * The busy night with what the agents said: the Analyst's briefs, the triage of the survivors and the
 * second agent. With `rules`, no model answered and each agent has a reason. `text` is added to all text
 * that a model wrote, and to the reasons.
 */
export function agentNight(answer: "model" | "rules", text = ""): LedgerEntry[] {
  const model = answer === "model";
  const use = (name: string, calls: number, tokens: number): object =>
    model ? { name, source: "model", calls, tokens } : { name, source: "rules", calls, tokens: 0, reason: `claude reported an error ${text}`.trim() };
  const brief = (summary: string): object => ({ use: use("analyst", 2, 12_400), summary: model ? summary : "", priorities: [], testGaps: [], duplication: [] });
  const triaged = (target: Mutant, importance: number, breaks: string | null, equivalent: string, reason: string): object =>
    ({ key: mutantKey(target), importance, breaks, equivalent, reason });
  const triage = (mutants: object[]): object => ({ use: use("triage", 1, 8000), mutants: model ? mutants : [] });
  const [goodBrief, bugBrief] = [brief(`Fix the rounding first ${text}`.trim()), brief("")];
  const goodTriage = triage([
    triaged(mutant(3), 1, null, "no", ""),
    // As in `busyNight("")`, with its space.
    triaged(mutant(9, '"<i>" '), 3, null, "likely", `the regex matches the same strings ${text}`.trim()),
  ]);
  const bugTriage = triage([triaged(mutant(30), 1, MUST, "no", "a discount below zero")]);
  const reviewer = use("reviewer", 1, 3000);
  const extra: Record<string, object> = {
    [`${GOOD}:analyst`]: { brief: goodBrief, agents: [(goodBrief as { use: object }).use] },
    [`${GOOD}:fixer`]: { triage: goodTriage, agents: [(goodTriage as { use: object }).use, reviewer] },
    [`${BUG}:analyst`]: { brief: bugBrief, agents: [(bugBrief as { use: object }).use] },
    [`${BUG}:fixer`]: { triage: bugTriage, agents: [(bugTriage as { use: object }).use] },
  };
  return busyNight().map((entry) => {
    if (entry.type !== "step" || entry.state !== "done") return entry;
    const more = extra[entry.key];
    return more === undefined ? entry : { ...entry, result: { ...(entry.result as object), ...more } as JsonValue };
  });
}

const READY = { state: "ready", branch: "b", head: "c".repeat(40), note: "", killed: [], unkilled: [], issues: [] };
const PASSED = { checks: [{ name: "test", state: "passed" }], gate: { status: "passed", conditions: [] } };

function plainCommit(sha: string, subject: string): LedgerEntry[] {
  return [done(`${sha}:intake`, intake(subject, false)), done(`${sha}:gatekeeper`, { pulls: [] })];
}

function gatekept(source: string, number: number, outcome: object): object {
  return { source, ...pull(number), ...outcome };
}

/**
 * A night whose fixes have the evidence of newer ledgers: a merged, a waiting, a suspected-bug and an
 * unfinished chain, a parked Gatekeeper with a failed gate, red CI, two commits without a finding and a
 * parked one. `text` is added to session ids and check names.
 */
export function evidenceNight(text = ""): LedgerEntry[] {
  const [merged, bug, unfinished, gate, red, quiet1, quiet2, parked] = ["5", "6", "7", "8", "9", "a", "c", "d"].map((digit) =>
    digit.repeat(40),
  ) as [string, string, string, string, string, string, string, string];
  const issues = ["Smells", "Long", "Deep", "Unused", "Magic"].map(issue);
  return [
    ...[merged, bug, unfinished, gate, red, quiet1, quiet2, parked].map((sha) => entry({ type: "queued", sha })),
    // New tests merged, and a source fix for five issues that waits after one repair.
    done(`${merged}:intake`, intake("Add units", true)),
    done(`${merged}:analyst`, { issues }),
    done(`${merged}:mutator`, mutation({ killed: 3, survived: 1 }, [mutant(333)])),
    done(`${merged}:fixer`, {
      fixes: [
        { source: "mutator", ...READY, killed: [mutant(333)], sessions: [`sess_m1 ${text}`.trim()] },
        { source: "analyst", ...READY, issues, sessions: ["sess_a1", "sess_a2"] },
      ],
      used: used(4, 4, 2),
    }),
    done(`${merged}:mutator:pr`, pull(11)),
    done(`${merged}:mutator:merge`, { number: 11, mergeCommit: "d".repeat(40) }),
    done(`${merged}:analyst:pr`, pull(12)),
    done(`${merged}:analyst:repair`, { state: "fixed", head: "e".repeat(40), first: "CI is not green", used: used(5, 4, 3) }),
    done(`${merged}:gatekeeper`, {
      pulls: [
        gatekept("mutator", 11, { action: "merge", reason: "CI and the quality gate passed, and only tests changed", ...PASSED }),
        gatekept("analyst", 12, { action: "leave-pr", reason: "sources changed", ...PASSED }),
      ],
    }),
    // A new test fails on the current code.
    done(`${bug}:intake`, intake("Add discounts", false)),
    done(`${bug}:mutator`, mutation({ survived: 1 }, [mutant(30)])),
    done(`${bug}:fixer`, {
      fixes: [
        { source: "mutator", state: "suspected-bug", branch: "b", head: "e".repeat(40), sessions: ["sess_b1"], failures: [] },
        { source: "analyst", ...NO_FIX },
      ],
      used: used(2, 1, 1),
    }),
    done(`${bug}:mutator:pr`, pull(13)),
    parkedStep(`${bug}:gatekeeper`, "https://github.com/acme/shop/pull/13: suspected bug"),
    // Tirion tried, and changed nothing.
    done(`${unfinished}:intake`, intake("Tweak", false)),
    done(`${unfinished}:mutator`, mutation({ survived: 2 }, [mutant(5), mutant(6)])),
    done(`${unfinished}:fixer`, {
      fixes: [{ source: "mutator", state: "none", reason: "2 mutants unkilled, skipped: likely equivalent", sessions: ["sess_u1"] }],
      used: used(2, 2, 1),
    }),
    done(`${unfinished}:gatekeeper`, { pulls: [] }),
    // CI passed, the quality gate failed.
    done(`${gate}:intake`, intake("Refactor", false)),
    done(`${gate}:analyst`, { issues: [issue("Smells")] }),
    done(`${gate}:fixer`, { fixes: [{ source: "analyst", ...READY, sessions: ["sess_g1"] }], used: used(1, 0, 1) }),
    done(`${gate}:analyst:pr`, pull(14)),
    entry({
      type: "step",
      key: `${gate}:gatekeeper`,
      state: "parked",
      reason: "https://github.com/acme/shop/pull/14: the SonarQube quality gate did not pass",
      result: {
        pulls: [
          gatekept("analyst", 14, {
            action: "park",
            reason: "the SonarQube quality gate did not pass",
            checks: [{ name: "test", state: "passed" }],
            gate: { status: "failed", conditions: [] },
          }),
        ],
      } as JsonValue,
    }),
    // Red CI after one repair: the quality gate was not asked.
    done(`${red}:intake`, intake("Speed up", false)),
    done(`${red}:mutator`, mutation({ survived: 1 }, [mutant(7)])),
    done(`${red}:fixer`, { fixes: [{ source: "mutator", ...READY, sessions: ["sess_r1"] }], used: used(1, 1, 1) }),
    done(`${red}:mutator:pr`, pull(15)),
    done(`${red}:mutator:repair`, { state: "refused", reason: "Tirion changed nothing", first: "CI is not green", used: used(2, 1, 2) }),
    entry({
      type: "step",
      key: `${red}:gatekeeper`,
      state: "parked",
      reason: "https://github.com/acme/shop/pull/15: CI is not green",
      result: {
        pulls: [
          gatekept("mutator", 15, {
            action: "park",
            reason: "CI is not green",
            checks: [{ name: `unit ${text}`.trim(), state: "failed" }, { name: "lint", state: "passed" }],
          }),
        ],
      } as JsonValue,
    }),
    ...plainCommit(quiet1, "Docs"),
    ...plainCommit(quiet2, "More docs"),
    done(`${parked}:intake`, intake("Broken", false)),
    parkedStep(`${parked}:mutator`, "the baseline tests fail"),
  ];
}

/** A night with everything in it. `text` is added wherever text comes from outside. */
/** The reproduce command of the busy night's suspected bug. */
export const BUG_COMMAND = "pnpm install && pnpm exec vitest run test/price.test.ts";

/** `command` null is a ledger from before reproduce commands. */
export function busyNight(text = "", command: string | null = BUG_COMMAND): LedgerEntry[] {
  const ready = { state: "ready", branch: "b", head: "c".repeat(40), note: "", killed: [], unkilled: [], issues: [] };
  return [
    ...[GOOD, BUG, FAILED, OPEN].map((sha) => entry({ type: "queued", sha })),
    // New tests merged, and a source fix that waits for a person.
    done(`${GOOD}:intake`, { ...intake(`Round prices <b>up</b> & @everyone \`now\` ${text}`, true), ...CODE }),
    done(`${GOOD}:analyst`, { issues: [issue(`Smells ${text}`)] }),
    done(`${GOOD}:mutator`, mutation({ killed: 14, survived: 2, flakyKills: 1, unattributed: 1 }, [mutant(3), mutant(9, `"<i>" ${text}`)], {
      baseline: { flaky: [{ file: "test/net.test.ts", name: `times out ${text}` }], failing: [] },
      skipped: [{ file: "src/price.ts", start: 20, end: 24, reason: "budget" }],
    })),
    done(`${GOOD}:fixer`, {
      fixes: [
        { source: "mutator", ...ready, killed: [mutant(3)], unkilled: [mutant(9)] },
        { source: "analyst", ...ready, issues: [issue("Smells")] },
      ],
      used: used(11.6, 17, 2),
    }),
    done(`${GOOD}:mutator:pr`, pull(1)),
    done(`${GOOD}:mutator:merge`, { number: 1, mergeCommit: "d".repeat(40) }),
    done(`${GOOD}:analyst:pr`, pull(2)),
    done(`${GOOD}:gatekeeper`, {
      pulls: [
        { source: "mutator", ...pull(1), action: "merge", reason: "CI and the quality gate passed, and only tests changed" },
        { source: "analyst", ...pull(2), action: "leave-pr", reason: `sources changed ${text}` },
      ],
    }),
    // A new test fails on the current code.
    done(`${BUG}:intake`, { ...intake("Add discounts", false), ...CODE }),
    done(`${BUG}:analyst`, { issues: [] }),
    done(`${BUG}:mutator`, mutation({ killed: 4, survived: 1 }, [mutant(30)])),
    done(`${BUG}:fixer`, {
      fixes: [
        {
          source: "mutator",
          state: "suspected-bug",
          branch: "b",
          head: "e".repeat(40),
          failures: [
            {
              file: "test/price.test.ts",
              name: "never goes below 0",
              output: `expected 0\n\n\`\`\`\ngot <-5> ${text}`,
              ...(command !== null && { command }),
            },
          ],
        },
        { source: "analyst", ...NO_FIX },
      ],
      used: used(5, 5, 1),
    }),
    done(`${BUG}:mutator:pr`, pull(3)),
    parkedStep(`${BUG}:gatekeeper`, "https://github.com/acme/shop/pull/3: suspected bug"),
    // Could not be read at all.
    parkedStep(`${FAILED}:intake`, `git fetch failed\nfatal: ${text}`),
    done(`${OPEN}:intake`, intake("Still running", false)),
  ];
}
