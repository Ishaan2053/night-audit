import { testKey } from "../adapters/baseline.ts";
import type { Mutant, TestRef } from "../adapters/types.ts";
import type { PullRequestRef } from "../git/github.ts";
import type { LedgerEntry } from "../ledger/entries.ts";
import { LedgerView } from "../ledger/view.ts";
import { mutantKey, NOTHING_USED, spend, type CommitBudget } from "../pipeline/guardrails.ts";
import type { RepairResult } from "../pipeline/repair.ts";
import type { Review } from "../review/reviewer.ts";
import { shortSha, type CommitStage, type Fix, type FixSource, type StageResults } from "../pipeline/types.ts";
import { buildChains, type Chains } from "./chain.ts";
import { finishedCommits, nightOf } from "./night.ts";
import { createRedactor, redactEntry } from "./redact.ts";
import { stepTime } from "./time.ts";

export interface ReportedCommit {
  /** Shortened, as everywhere in the report. */
  sha: string;
  subject: string;
  /** `unknown` when the commit could not be read. */
  author: "agent" | "human" | "unknown";
}

export interface ReportedPull extends PullRequestRef {
  sha: string;
  source: FixSource;
  state: "merged" | "waiting" | "suspected-bug";
  /** Why it was merged or not. */
  reason: string;
  /** What the one repair by Tirion led to. Missing when there was none. */
  repair?: string;
  /** What the second agent said, such as `objected: ...` or `not reviewed: ...`. Missing without a review. */
  review?: string;
}

export interface SuspectedBug {
  sha: string;
  file: string;
  name: string;
  output: string;
  /** Installs and runs the test's file. Missing in older ledgers. */
  command?: string;
  pull?: PullRequestRef;
}

/** Everything that the Markdown, Slack and HTML outputs show about one night. */
export interface NightReport {
  night: string;
  commits: ReportedCommit[];
  /** Commits that are not finished yet. */
  queued: number;
  mutants: {
    generated: number;
    killed: number;
    survived: number;
    /** Only unstable tests failed, or the tool could not test the mutant. */
    inconclusive: number;
    /** The part of `killed` that an unstable test may have caused. */
    unattributed: number;
    /** Survivors that the tests in a pull request kill. */
    killedByNewTests: number;
  };
  /** Survivors that no new test kills. */
  survivors: (Mutant & { commit: string })[];
  /** Commits with mutants of which the tool could not test any. */
  untested: string[];
  /** Changed lines that were not mutated, because the budget was used up. */
  skippedLines: number;
  issues: { found: number; fixMerged: number; fixWaiting: number };
  pulls: ReportedPull[];
  bugs: SuspectedBug[];
  parked: { sha: string; stage: string; reason: string }[];
  flakyTests: TestRef[];
  used: CommitBudget;
  /** The time between start and end of the steps of these commits, in milliseconds. */
  stepMs: number;
  /** The agent runs of the Analyst and the Fixer. `rules` counts those that ended with the fixed rules. */
  agents: AgentsUsed;
  /** The evidence of each fix, from finding to decision. */
  chains: Chains;
}

export interface AgentsUsed {
  runs: number;
  calls: number;
  tokens: number;
  rules: number;
}

/** What the ledger has about one finished commit. A parked commit lacks the later stages. */
interface Audit {
  sha: string;
  results: Partial<StageResults>;
  pulls: ReportedPull[];
  used: Partial<CommitBudget>;
}

function resultsOf(view: LedgerView, sha: string): Partial<StageResults> {
  const read = <S extends CommitStage>(stage: S): StageResults[S] | undefined => {
    const status = view.status(`${sha}:${stage}`);
    // Only that stage records this key, so its type is known.
    return status.state === "done" ? (status.result as unknown as StageResults[S]) : undefined;
  };
  const [intake, analyst, mutator] = [read("intake"), read("analyst"), read("mutator")];
  const [fixer, gatekeeper] = [read("fixer"), read("gatekeeper")];
  return {
    ...(intake && { intake }),
    ...(analyst && { analyst }),
    ...(mutator && { mutator }),
    ...(fixer && { fixer }),
    ...(gatekeeper && { gatekeeper }),
  };
}

/** From the effects, not from the Gatekeeper's result: a parked step has none. */
function pullOf(view: LedgerView, sha: string, fix: Fix, { gatekeeper }: Partial<StageResults>): ReportedPull[] {
  const opened = view.effectStatus(`${sha}:${fix.source}:pr`);
  if (opened.state !== "done") return [];
  // Only `PullRequests.create` records this key.
  const { number, url } = opened.result as unknown as PullRequestRef;
  const common = { number, url, sha: shortSha(sha), source: fix.source };
  if (fix.state === "suspected-bug") {
    return [{ ...common, state: "suspected-bug", reason: "new tests fail on the current code" }];
  }
  const merged = view.effectStatus(`${sha}:${fix.source}:merge`).state === "done";
  const outcome = gatekeeper?.pulls.find((pull) => pull.source === fix.source);
  const fallback = merged ? "merged before the commit was parked" : "the commit is parked";
  const repair = outcome?.repair ?? describeRepair(repairOf(view, sha, fix.source));
  const review = describeReview(fix.state === "ready" ? fix.review : undefined, repair);
  const state = merged ? "merged" : "waiting";
  return [{ ...common, state, reason: outcome?.reason ?? fallback, ...(repair !== undefined && { repair }), ...(review !== undefined && { review }) }];
}

/** The review is of the version that the Fixer made, so not of a repair. */
function describeReview(review: Review | undefined, repair: string | undefined): string | undefined {
  if (review === undefined) return undefined;
  const said = review.state === "unavailable" ? `not reviewed: ${review.reason}` : `${review.state}: ${review.reason}`;
  const text = review.rounds >= 2 ? `${said} (after one send-back)` : said;
  return repair === undefined ? text : `${text} (of the version before the repair)`;
}

function repairOf(view: LedgerView, sha: string, source: FixSource): RepairResult | undefined {
  const status = view.effectStatus(`${sha}:${source}:repair`);
  // Only `repairFix` records this key.
  return status.state === "done" ? (status.result as unknown as RepairResult) : undefined;
}

/** For a parked Gatekeeper, which has no outcome of the pull request. */
function describeRepair(repair: RepairResult | undefined): string | undefined {
  if (repair === undefined) return undefined;
  return repair.state === "fixed" ? `repaired once after: ${repair.first}` : `one repair was tried: ${repair.reason}`;
}

/** The totals are cumulative: a repair counts on from the Fixer, a second one from the first. */
function usedOf(view: LedgerView, sha: string, results: Partial<StageResults>): Partial<CommitBudget> {
  const repairs = (results.fixer?.fixes ?? []).flatMap(({ source }) => repairOf(view, sha, source)?.used ?? []);
  return repairs.at(-1) ?? (results.fixer ?? results.mutator)?.used ?? {};
}

function auditOf(view: LedgerView, sha: string): Audit {
  const results = resultsOf(view, sha);
  const fixes = results.fixer?.fixes ?? [];
  return { sha, results, pulls: fixes.flatMap((fix) => pullOf(view, sha, fix, results)), used: usedOf(view, sha, results) };
}

function describeCommit({ sha, results: { intake } }: Audit): ReportedCommit {
  if (intake === undefined) return { sha: shortSha(sha), subject: "", author: "unknown" };
  return { sha: shortSha(sha), subject: intake.subject, author: intake.agentAuthored ? "agent" : "human" };
}

/** A fix counts only when it has a pull request: otherwise nobody can get at it. */
function deliveredFix({ results, pulls }: Audit, source: FixSource): { fix: Extract<Fix, { state: "ready" }>; pull: ReportedPull } | undefined {
  const fix = results.fixer?.fixes.find((candidate) => candidate.source === source);
  const pull = pulls.find((candidate) => candidate.source === source);
  return fix?.state === "ready" && pull !== undefined ? { fix, pull } : undefined;
}

function killedByNewTests(audit: Audit): Mutant[] {
  return deliveredFix(audit, "mutator")?.fix.killed ?? [];
}

function remainingSurvivors(audit: Audit): NightReport["survivors"] {
  const killed = new Set(killedByNewTests(audit).map(mutantKey));
  const survivors = audit.results.mutator?.survivors ?? [];
  return survivors
    .filter((mutant) => !killed.has(mutantKey(mutant)))
    .map((mutant) => ({ ...mutant, commit: shortSha(audit.sha) }));
}

function isUntested({ results: { mutator } }: Audit): boolean {
  if (mutator === undefined) return false;
  const { killed, survived, flakyKills, errors } = mutator.counts;
  return errors > 0 && killed + survived + flakyKills === 0;
}

function fixedIssues(audit: Audit, state: ReportedPull["state"]): number {
  const delivered = deliveredFix(audit, "analyst");
  return delivered?.pull.state === state ? delivered.fix.issues.length : 0;
}

function suspectedBugs({ sha, results, pulls }: Audit): SuspectedBug[] {
  return (results.fixer?.fixes ?? []).flatMap((fix) => {
    if (fix.state !== "suspected-bug") return [];
    const pull = pulls.find(({ source }) => source === fix.source);
    return fix.failures.map((failure) => ({ sha: shortSha(sha), ...failure, ...(pull && { pull }) }));
  });
}

/** From the ledger only. Older entries have no `agents`. */
function agentsUsed(audits: readonly Audit[]): AgentsUsed {
  const uses = audits.flatMap(({ results: { analyst, fixer } }) => [...(analyst?.agents ?? []), ...(fixer?.agents ?? [])]);
  return {
    runs: uses.length,
    calls: uses.reduce((total, { calls }) => total + calls, 0),
    tokens: uses.reduce((total, { tokens }) => total + tokens, 0),
    rules: uses.filter(({ source }) => source === "rules").length,
  };
}

function uniqueTests(tests: readonly TestRef[]): TestRef[] {
  return [...new Map(tests.map((test) => [testKey(test), test])).values()];
}

/**
 * Builds the report of one night from the entries of the ledger. Later entries are ignored, so a
 * report that is built again has the same content. `secrets` are removed from all text.
 */
export function buildReport(
  entries: readonly LedgerEntry[],
  night: string,
  secrets: readonly (string | undefined)[] = [],
): NightReport {
  const redact = createRedactor(secrets);
  // `YYYY-MM-DD` sorts by date.
  const known = entries.filter(({ at }) => nightOf(at) <= night).map((entry) => redactEntry(entry, redact));
  const view = new LedgerView(known);
  const shas = [...finishedCommits(known)].flatMap(([sha, finish]) => (finish.night === night ? [sha] : []));
  const audits = shas.map((sha) => auditOf(view, sha));
  const sum = (count: (audit: Audit) => number): number => audits.reduce((total, audit) => total + count(audit), 0);
  const countOf = (name: "killed" | "survived" | "flakyKills" | "errors" | "unattributed"): number =>
    sum(({ results }) => results.mutator?.counts[name] ?? 0);

  const [killed, survived, inconclusive] = [countOf("killed"), countOf("survived"), countOf("flakyKills") + countOf("errors")];
  return {
    night,
    commits: audits.map(describeCommit),
    queued: view.queue().length,
    mutants: {
      generated: killed + survived + inconclusive,
      killed,
      survived,
      inconclusive,
      unattributed: countOf("unattributed"),
      killedByNewTests: sum((audit) => killedByNewTests(audit).length),
    },
    survivors: audits.flatMap(remainingSurvivors),
    untested: audits.filter(isUntested).map(({ sha }) => shortSha(sha)),
    skippedLines: sum(({ results }) =>
      (results.mutator?.skipped ?? []).reduce((lines, { start, end }) => lines + end - start + 1, 0),
    ),
    issues: {
      found: sum(({ results }) => results.analyst?.issues.length ?? 0),
      fixMerged: sum((audit) => fixedIssues(audit, "merged")),
      fixWaiting: sum((audit) => fixedIssues(audit, "waiting")),
    },
    pulls: audits.flatMap(({ pulls }) => pulls),
    bugs: audits.flatMap(suspectedBugs),
    parked: view
      .parked()
      .filter(({ sha }) => shas.includes(sha))
      .map(({ sha, stage, reason }) => ({ sha: shortSha(sha), stage, reason })),
    flakyTests: uniqueTests(audits.flatMap(({ results }) => results.mutator?.baseline.flaky ?? [])),
    // The Fixer continues the count of the Mutator, and a repair that of the Fixer.
    used: audits.reduce((used, audit) => spend(used, audit.used), NOTHING_USED),
    stepMs: stepTime(known, shas),
    agents: agentsUsed(audits),
    chains: buildChains(view, audits),
  };
}
