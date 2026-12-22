import { testKey } from "../adapters/baseline.ts";
import type { Mutant, TestRef } from "../adapters/types.ts";
import type { PullRequestRef } from "../git/github.ts";
import type { LedgerEntry } from "../ledger/entries.ts";
import { LedgerView } from "../ledger/view.ts";
import { isAutoRetryOf } from "../pipeline/auto-retry.ts";
import { recordedConfirmations, type RecordedConfirmation } from "../pipeline/confirm.ts";
import { mutantKey, NOTHING_USED, spend, type CommitBudget, type MutantAttempts } from "../pipeline/guardrails.ts";
import type { AgentUse } from "../agents/run-agent.ts";
import { COVERAGE_TOOL, wasAnswered, type SonarToolCall } from "../agents/sonar-calls.ts";
import type { TriagedMutant } from "../agents/triage.ts";
import type { Restart } from "../heartbeat/beats.ts";
import { REFUSED_SINCE } from "../pipeline/ask-tirion.ts";
import type { RepairResult } from "../pipeline/repair.ts";
import { shortSha, type CommitStage, type Fix, type FixSource, type IntakeResult, type StageResults } from "../pipeline/types.ts";
import type { AuthorKind } from "../git/authorship.ts";
import { agentRows, type AgentRow } from "./agents.ts";
import { buildChains, describeReview, type Chains } from "./chain.ts";
import { finishedCommits, nightOf } from "./night.ts";
import { createRedactor, redactEntry } from "./redact.ts";
import { readableOutput } from "./test-output.ts";
import { stepTime } from "./time.ts";

export interface ReportedCommit {
  /** Shortened, as everywhere in the report. */
  sha: string;
  subject: string;
  /** `unknown` when the commit could not be read. A `bot` is one that is not a coding agent, such as Renovate. */
  author: AuthorKind | "unknown";
  /** The mutants of the commit that no test killed, before any new test. */
  survivors: number;
}

/** The place of an issue that a fix is for. */
export interface FixedIssue {
  rule: string;
  path: string;
  line?: number;
}

export interface ReportedPull extends PullRequestRef {
  sha: string;
  /** The subject of the audited commit. Missing when it is not known. */
  subject?: string;
  /** The mutants that the new tests kill. Missing when the ledger names none. */
  killed?: Pick<Mutant, "file" | "line">[];
  /** The SonarQube issues that the fix is for. Missing when the ledger names none. */
  issues?: FixedIssue[];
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
  /** The fix that found it. Missing in reports that were not built from a ledger. */
  source?: FixSource;
  file: string;
  name: string;
  output: string;
  /** Installs and runs the test's file. Missing in older ledgers. */
  command?: string;
  pull?: PullRequestRef;
}

/** What the property tests of one commit led to. */
export interface ReportedFuzz {
  sha: string;
  reason: string;
}

/** What the report shows that the ledger does not have. */
export interface ReportContext {
  /** The audited repository as `owner/name`, or the name of its folder. Never a URL. */
  repository?: string | undefined;
  /** How long the run of the night lasted, in milliseconds. */
  runMs?: number | undefined;
  /** When the run was killed and continued, oldest first. */
  restarts?: readonly Restart[] | undefined;
}

/** A wait for a model provider that refused, such as at a plan limit. Both times are ISO 8601, UTC. */
export interface ProviderWait {
  /** The audited commit, shortened. */
  sha: string;
  since: string;
  until: string;
}

/** Everything that the Markdown, Slack and HTML outputs show about one night. */
export interface NightReport {
  night: string;
  /** From `ReportContext`. Missing when not known. */
  repository?: string;
  /** From `ReportContext`. Missing when not known. */
  runMs?: number;
  /** From `ReportContext`. Missing when there was none, or when that is not known. */
  restarts?: readonly Restart[];
  commits: ReportedCommit[];
  /** Commits with a changed line in a file in scope. Missing when the ledger does not tell. */
  withCode?: number;
  /** Commits of which SonarQube's coverage of a changed file could not be read. */
  coverageFailed: number;
  /** The waits of commits that are not parked any more: a parked one has its reason under "Needs you". */
  providerWaits: ProviderWait[];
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
  /**
   * Survivors that no new test kills. Those that may break a `mustNeverBreak` item come first, then by
   * importance, as the triage of a model says. Without one, in the order of the Mutator.
   */
  survivors: ReportedSurvivor[];
  /** The Analyst's briefs, for the commits that have one. */
  briefs: ReportedBrief[];
  /** One row per agent. Empty when no agent ran. */
  agentRows: AgentRow[];
  /** Commits with mutants of which the tool could not test any. */
  untested: string[];
  /** Changed lines that were not mutated, because the budget was used up. */
  skippedLines: number;
  issues: ReportedIssues;
  /** Issues that `sonar.minSeverity` or `sonar.ignoreRules` left out. They are not in `issues`. */
  issuesLeftOut: number;
  /** Issues that SonarQube still had open this night, the night after their fix was merged. */
  openIssues: ReportedOpenIssue[];
  /** New security hotspots on changed lines, for a person to review. They are not sent to Tirion. */
  hotspots: ReportedHotspot[];
  pulls: ReportedPull[];
  bugs: SuspectedBug[];
  /** One per commit with property tests. Empty when `fuzz.enabled` was off. */
  fuzzed: ReportedFuzz[];
  parked: { sha: string; stage: string; reason: string }[];
  /** Commits that a run put back into the queue by itself this night, after they were parked for a machine reason. */
  autoRetried: number;
  flakyTests: TestRef[];
  /** A Slack try of the night was interrupted, so the message may or may not have been posted. */
  slackUncertain: boolean;
  used: CommitBudget;
  /** The time between start and end of the steps of these commits, in milliseconds. */
  stepMs: number;
  /** The agent runs of the Analyst, the Fixer and the repairs. `rules` counts those that ended with the fixed rules. */
  agents: AgentsUsed;
  /** The evidence of each fix, from finding to decision. */
  chains: Chains;
}

/**
 * The SonarQube issues of the commits of the night. `confirmed`: a fix was merged and SonarQube says the
 * issue is closed. `waiting`: a fix waits for a merge or for SonarQube. `before`: what SonarQube said
 * this night of the fixes merged the night before.
 */
export interface ReportedIssues {
  found: number;
  confirmed: number;
  waiting: number;
  before: { closed: number; open: number };
}

export interface ReportedOpenIssue {
  key: string;
  /** The audited commit, shortened. */
  sha: string;
  rule: string;
  path: string;
  line?: number;
  url: string;
}

export interface ReportedHotspot {
  key: string;
  sha: string;
  rule: string;
  /** `HIGH`, `MEDIUM` or `LOW`. */
  vulnerabilityProbability: string;
  path: string;
  line?: number;
  url: string;
}

/** A surviving mutant, with what the triage of a model says about it. */
export type ReportedSurvivor = Mutant & {
  commit: string;
  /** `1` is the most important. Missing without a triage of a model. */
  importance?: number;
  /** The `mustNeverBreak` item that the mutant may break. */
  mayBreak?: string;
  /**
   * Set only when the triage agent's model called the mutant likely equivalent: why. May be empty. The
   * memory of earlier nights gives no verdict, it only knows that Tirion could not kill the mutant.
   */
  equivalent?: string;
  /** Set when it was not tried again, since Tirion could not kill it on an earlier night: when that was first. */
  triedBefore?: string;
  /** How often Tirion tried to kill it this night. Missing when that is not known, such as in older ledgers. */
  attempts?: number;
};

export interface ReportedBrief {
  sha: string;
  /** Whether the commit has a SonarQube issue or a surviving mutant, so that there was something to advise on. */
  hasFinding: boolean;
  source: "model" | "rules";
  /** Why the fixed rules decided. */
  reason?: string;
  /** What the model wrote. Missing with the fixed rules and when it is empty. */
  summary?: string;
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
  /** The repair agent of each repair of the commit. */
  repairs: AgentUse[];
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

/** What a fix is for. An older ledger may lack a list. */
function protectedBy(fix: Fix): Pick<ReportedPull, "killed" | "issues"> {
  if (fix.state !== "ready") return {};
  const { killed = [], issues = [] } = fix as Partial<typeof fix>;
  const places = issues.map(({ rule, path, lines }) => ({ rule, path, ...(lines !== undefined && { line: lines.start }) }));
  return {
    ...(killed.length > 0 && { killed: killed.map(({ file, line }) => ({ file, line })) }),
    ...(places.length > 0 && { issues: places }),
  };
}

/** From the effects, not from the Gatekeeper's result: a parked step has none. */
function pullOf(view: LedgerView, sha: string, fix: Fix, { intake, gatekeeper }: Partial<StageResults>): ReportedPull[] {
  const opened = view.effectStatus(`${sha}:${fix.source}:pr`);
  if (opened.state !== "done") return [];
  // Only `PullRequests.create` records this key.
  const { number, url } = opened.result as unknown as PullRequestRef;
  const subject = intake?.subject ?? "";
  const common = { number, url, sha: shortSha(sha), ...(subject !== "" && { subject }), source: fix.source, ...protectedBy(fix) };
  if (fix.state === "suspected-bug") {
    const kind = fix.source === "fuzzer" ? "property tests" : "new tests";
    return [{ ...common, state: "suspected-bug", reason: `${kind} fail on the current code` }];
  }
  const merged = view.effectStatus(`${sha}:${fix.source}:merge`).state === "done";
  const outcome = gatekeeper?.pulls.find((pull) => pull.source === fix.source);
  const fallback = merged ? "merged before the commit was parked" : "the commit is parked";
  const repair = outcome?.repair ?? describeRepair(repairOf(view, sha, fix.source));
  const review = describeReview(fix.state === "ready" ? fix.review : undefined, repair !== undefined);
  const state = merged ? "merged" : "waiting";
  return [{ ...common, state, reason: outcome?.reason ?? fallback, ...(repair !== undefined && { repair }), ...(review !== undefined && { review }) }];
}

function repairOf(view: LedgerView, sha: string, source: FixSource): RepairResult | undefined {
  const status = view.effectStatus(`${sha}:${source}:repair`);
  // Only `repairFix` records this key.
  return status.state === "done" ? (status.result as unknown as RepairResult) : undefined;
}

/** What the repair agent used for each repair of the commit. */
function repairUses(view: LedgerView, sha: string, fixer: Partial<StageResults>["fixer"]): AgentUse[] {
  return (fixer?.fixes ?? []).flatMap(({ source }) => repairOf(view, sha, source)?.brief?.use ?? []);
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
  const pulls = fixes.flatMap((fix) => pullOf(view, sha, fix, results));
  return { sha, results, pulls, used: usedOf(view, sha, results), repairs: repairUses(view, sha, results.fixer) };
}

function describeCommit({ sha, results: { intake, mutator } }: Audit): ReportedCommit {
  const survivors = mutator?.survivors.length ?? 0;
  if (intake === undefined) return { sha: shortSha(sha), subject: "", author: "unknown", survivors };
  return { sha: shortSha(sha), subject: intake.subject, author: authorOf(intake), survivors };
}

/** Older ledgers have `agentAuthored: boolean` instead of `author`. */
export function authorOf(intake: IntakeResult): AuthorKind {
  const { author, agentAuthored } = intake as Partial<IntakeResult> & { agentAuthored?: unknown };
  if (author !== undefined) return author;
  return agentAuthored === true ? "agent" : "human";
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

/** What the triage of a model says, by `mutantKey`. Empty without one: the fixed rules say nothing. */
function triageByKey({ results: { fixer } }: Audit): Map<string, TriagedMutant> {
  const triage = fixer?.triage;
  if (triage?.use.source !== "model") return new Map();
  return new Map(triage.mutants.map((triaged) => [triaged.key, triaged]));
}

function labelled(mutant: Mutant, commit: string, triaged: TriagedMutant | undefined): ReportedSurvivor {
  if (triaged === undefined) return { ...mutant, commit };
  const { importance, breaks, equivalent, reason } = triaged;
  return { ...mutant, commit, importance, ...(breaks !== null && { mayBreak: breaks }), ...(equivalent === "likely" && { equivalent: reason }) };
}

function remainingSurvivors(audit: Audit): ReportedSurvivor[] {
  const killed = new Set(killedByNewTests(audit).map(mutantKey));
  const triage = triageByKey(audit);
  const remembered = new Map((audit.results.fixer?.remembered ?? []).map(({ key, firstSeen }) => [key, firstSeen]));
  const attempts = attemptsOf(audit);
  const survivors = audit.results.mutator?.survivors ?? [];
  return survivors
    .filter((mutant) => !killed.has(mutantKey(mutant)))
    .map((mutant) => {
      const key = mutantKey(mutant);
      const survivor = labelled(mutant, shortSha(audit.sha), triage.get(key));
      const [triedBefore, tried] = [remembered.get(key), attempts === undefined ? undefined : (attempts[key] ?? 0)];
      return { ...survivor, ...(triedBefore !== undefined && { triedBefore }), ...(tried !== undefined && { attempts: tried }) };
    });
}

/** The attempts of the tests of the Mutator. Undefined when not recorded, such as in older ledgers. */
function attemptsOf({ results: { fixer } }: Audit): MutantAttempts | undefined {
  const fix = fixer?.fixes.find(({ source }) => source === "mutator");
  return fix !== undefined && "attempts" in fix ? fix.attempts : undefined;
}

/** A stable sort: without a triage, every survivor has the same rank and keeps its place. */
function byTriage(survivors: readonly ReportedSurvivor[]): ReportedSurvivor[] {
  const rank = ({ mayBreak, importance = 2 }: ReportedSurvivor): number => (mayBreak === undefined ? 10 : 0) + importance;
  return survivors.toSorted((a, b) => rank(a) - rank(b));
}

/** Undefined when no commit was read, or when an older ledger does not name the files of one. */
function countWithCode(audits: readonly Audit[]): number | undefined {
  const intakes = audits.flatMap(({ results: { intake } }) => (intake === undefined ? [] : [intake as Partial<IntakeResult>]));
  if (intakes.length === 0 || intakes.some(({ files }) => files === undefined)) return undefined;
  return intakes.filter(({ files = [] }) => files.some(({ ranges }) => ranges.length > 0)).length;
}

/** Whether the coverage of a changed file was asked for and never answered. A call without a path was the agent's mistake. */
function isCoverageMissing({ results: { analyst } }: Audit): boolean {
  // Missing in older ledgers, also when there is a brief.
  const calls: SonarToolCall[] = analyst?.brief?.sonarCalls ?? [];
  return calls.some(({ tool, path }) => tool === COVERAGE_TOOL && path !== undefined && !wasAnswered(calls, tool, path));
}

/** The waits that ended this night, from the reasons of steps that gave up. A wait that helped is not in the ledger. */
function providerWaitsOf(known: readonly LedgerEntry[], night: string, parked: ReadonlySet<string>): ProviderWait[] {
  return known.flatMap((entry) => {
    if (entry.type !== "step" || !("reason" in entry) || nightOf(entry.at) !== night) return [];
    const [sha = ""] = entry.key.split(":");
    if (parked.has(sha) || !entry.reason.startsWith(REFUSED_SINCE)) return [];
    const since = /^[\d-]+T[\d:.]+Z/.exec(entry.reason.slice(REFUSED_SINCE.length))?.[0];
    return since === undefined ? [] : [{ sha: shortSha(sha), since, until: entry.at }];
  });
}

function briefOf({ sha, results: { analyst, mutator } }: Audit): ReportedBrief[] {
  const brief = analyst?.brief;
  if (analyst === undefined || brief === undefined) return [];
  const { source, reason } = brief.use;
  const summary = source === "model" && brief.summary.trim() !== "" ? brief.summary : undefined;
  const hasFinding = analyst.issues.length > 0 || (mutator?.survivors.length ?? 0) > 0;
  return [{ sha: shortSha(sha), hasFinding, source, ...(source === "rules" && reason !== undefined && { reason }), ...(summary !== undefined && { summary }) }];
}

function isUntested({ results: { mutator } }: Audit): boolean {
  if (mutator === undefined) return false;
  const { killed, survived, flakyKills, errors } = mutator.counts;
  return errors > 0 && killed + survived + flakyKills === 0;
}

/** The last answer of SonarQube about each issue, up to the night. */
function lastAnswers(entries: readonly LedgerEntry[]): Map<string, RecordedConfirmation> {
  return new Map(recordedConfirmations(entries).map((answer) => [answer.key, answer]));
}

/** An `open` on the night of the merge may only mean that SonarQube has not analysed the merge yet. */
function isStillOpen(answer: RecordedConfirmation | undefined): boolean {
  return answer?.state === "open" && answer.merged < answer.night;
}

/** How many issues of the commit with a delivered fix SonarQube confirmed closed, and how many wait. */
function fixedIssues(audit: Audit, answers: ReadonlyMap<string, RecordedConfirmation>): { confirmed: number; waiting: number } {
  const delivered = deliveredFix(audit, "analyst");
  if (delivered === undefined) return { confirmed: 0, waiting: 0 };
  const { issues } = delivered.fix;
  if (delivered.pull.state !== "merged") return { confirmed: 0, waiting: issues.length };
  const confirmed = issues.filter(({ key }) => answers.get(key)?.state === "closed").length;
  const open = issues.filter(({ key }) => isStillOpen(answers.get(key))).length;
  return { confirmed, waiting: issues.length - confirmed - open };
}

function reportedIssues(audits: readonly Audit[], known: readonly LedgerEntry[], night: string): ReportedIssues {
  const answers = lastAnswers(known);
  const fixed = audits.map((audit) => fixedIssues(audit, answers));
  const tonight = [...answers.values()].filter((answer) => answer.night === night && answer.merged < night);
  return {
    found: audits.reduce((total, { results }) => total + (results.analyst?.issues.length ?? 0), 0),
    confirmed: fixed.reduce((total, { confirmed }) => total + confirmed, 0),
    waiting: fixed.reduce((total, { waiting }) => total + waiting, 0),
    before: {
      closed: tonight.filter(({ state }) => state === "closed").length,
      open: tonight.filter(({ state }) => state === "open").length,
    },
  };
}

/** The issues still open after their fix, as SonarQube said this night. */
function openIssuesOf(known: readonly LedgerEntry[], night: string): ReportedOpenIssue[] {
  return [...lastAnswers(known).values()]
    .filter((answer) => answer.night === night && isStillOpen(answer))
    .map(({ key, sha, rule, path, line, url }) => ({ key, sha: shortSha(sha), rule, path, ...(line !== undefined && { line }), url }));
}

function hotspotsOf({ sha, results: { analyst } }: Audit): ReportedHotspot[] {
  return (analyst?.hotspots ?? []).map(({ key, rule, vulnerabilityProbability, path, lines, url }) => ({
    key,
    sha: shortSha(sha),
    rule,
    vulnerabilityProbability,
    path,
    ...(lines !== undefined && { line: lines.start }),
    url,
  }));
}

function suspectedBugs({ sha, results, pulls }: Audit): SuspectedBug[] {
  return (results.fixer?.fixes ?? []).flatMap((fix) => {
    if (fix.state !== "suspected-bug") return [];
    const pull = pulls.find(({ source }) => source === fix.source);
    return fix.failures.map((failure) => ({
      sha: shortSha(sha),
      source: fix.source,
      ...failure,
      output: readableOutput(failure.output),
      ...(pull && { pull }),
    }));
  });
}

function fuzzedOf({ sha, results }: Audit): ReportedFuzz[] {
  const fix = results.fixer?.fixes.find(({ source }) => source === "fuzzer");
  if (fix === undefined) return [];
  if (fix.state === "suspected-bug") return [{ sha: shortSha(sha), reason: `suspected bug: ${fix.failures.map(({ name }) => name).join(", ")}` }];
  return [{ sha: shortSha(sha), reason: "reason" in fix ? fix.reason : fix.state }];
}

/** From the ledger only. Older entries have no `agents`. */
function agentsUsed(audits: readonly Audit[]): AgentsUsed {
  const uses = audits.flatMap(({ results: { analyst, fixer }, repairs }) => [...(analyst?.agents ?? []), ...(fixer?.agents ?? []), ...repairs]);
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
/** The effects of the Slack message of a night have keys `night-<date>:reporter:slack-<try>`. */
export function slackKeyPrefix(night: string): `${string}:${string}:slack-` {
  return `night-${night}:reporter:slack-`;
}

/**
 * Whether a try to post the message of the night was left open or settled as uncertain. All entries,
 * not only those up to the night: the key names the night, and the try can come after noon.
 */
function isSlackUncertain(entries: readonly LedgerEntry[], night: string): boolean {
  const prefix = slackKeyPrefix(night);
  const last = new Map<string, LedgerEntry>();
  for (const entry of entries) if (entry.type === "effect" && entry.key.startsWith(prefix)) last.set(entry.key, entry);
  return [...last.values()].some((entry) => {
    if (entry.type !== "effect") return false;
    if (entry.state === "started") return true;
    // Only `notifySlack` records these keys.
    return (entry.result as { uncertain?: unknown } | null)?.uncertain === true;
  });
}

export function buildReport(
  entries: readonly LedgerEntry[],
  night: string,
  secrets: readonly (string | undefined)[] = [],
  { repository, runMs, restarts = [] }: ReportContext = {},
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

  const withCode = countWithCode(audits);
  const [killed, survived, inconclusive] = [countOf("killed"), countOf("survived"), countOf("flakyKills") + countOf("errors")];
  return {
    night,
    ...(repository !== undefined && repository !== "" && { repository: redact(repository) }),
    ...(runMs !== undefined && runMs > 0 && { runMs }),
    ...(restarts.length > 0 && { restarts }),
    commits: audits.map(describeCommit),
    ...(withCode !== undefined && { withCode }),
    coverageFailed: audits.filter(isCoverageMissing).length,
    providerWaits: providerWaitsOf(known, night, new Set(view.parked().map(({ sha }) => sha))),
    queued: view.queue().length,
    mutants: {
      generated: killed + survived + inconclusive,
      killed,
      survived,
      inconclusive,
      unattributed: countOf("unattributed"),
      killedByNewTests: sum((audit) => killedByNewTests(audit).length),
    },
    survivors: byTriage(audits.flatMap(remainingSurvivors)),
    briefs: audits.flatMap(briefOf),
    agentRows: agentRows(audits.map(({ sha, results: { analyst, fixer }, repairs }) => ({ sha, analyst, fixer, repairs }))),
    untested: audits.filter(isUntested).map(({ sha }) => shortSha(sha)),
    skippedLines: sum(({ results }) =>
      (results.mutator?.skipped ?? []).reduce((lines, { start, end }) => lines + end - start + 1, 0),
    ),
    issues: reportedIssues(audits, known, night),
    issuesLeftOut: sum(({ results }) => results.analyst?.leftOut ?? 0),
    openIssues: openIssuesOf(known, night),
    hotspots: audits.flatMap(hotspotsOf),
    pulls: audits.flatMap(({ pulls }) => pulls),
    bugs: audits.flatMap(suspectedBugs),
    fuzzed: audits.flatMap(fuzzedOf),
    parked: view
      .parked()
      .filter(({ sha }) => shas.includes(sha))
      .map(({ sha, stage, reason }) => ({ sha: shortSha(sha), stage, reason })),
    autoRetried: known.filter((entry) => entry.type === "effect" && entry.state === "done" && isAutoRetryOf(entry.key, night)).length,
    flakyTests: uniqueTests(audits.flatMap(({ results }) => results.mutator?.baseline.flaky ?? [])),
    slackUncertain: isSlackUncertain(entries, night),
    // The Fixer continues the count of the Mutator, and a repair that of the Fixer.
    used: audits.reduce((used, audit) => spend(used, audit.used), NOTHING_USED),
    stepMs: stepTime(known, shas),
    agents: agentsUsed(audits),
    chains: buildChains(view, audits),
  };
}
