import type { AgentRow } from "./agents.ts";
import type {
  AgentsUsed,
  NightReport,
  ReportedBrief,
  ReportedCommit,
  ReportedHotspot,
  ReportedOpenIssue,
  ReportedPull,
  ReportedSurvivor,
  SuspectedBug,
} from "./build.ts";
import type { ChainLink, EvidenceChain } from "./chain.ts";
import { commitsWithBug, needsYou, placeOf, type WaitingPull } from "./needs.ts";
import { timeUsed } from "./time.ts";
import type { NightPoint } from "./trends.ts";

/** What a renderer shows besides the report of the night. */
export interface RenderOptions {
  /** The night and those before it, oldest first, from `buildTrends`. */
  trends?: readonly NightPoint[];
  /** The file name of the card of the night, next to the report. Shown right below the title. */
  card?: string;
  /** A note for the reader, such as that this is a demo. Shown near the title, also on a quiet night. */
  notice?: string | undefined;
  /** What made the report, from `formatProvenance`. Its last line, in small print. */
  provenance?: string | undefined;
}

export const QUIET = "Nothing merged. Nothing to audit.";

/** A piece of a line. Text from outside is always `code` or `output`, so it cannot act as markup. */
export type Inline = string | { code: string } | { text: string; url: string };

export interface Item {
  line: Inline[];
  /** Shown as a block below the line. */
  output?: string;
  /** A shell line for a person to copy, shown whole as a block below the line. */
  command?: string;
}

/** Each cell is one part. A renderer escapes what the format needs, such as `|` in Markdown. */
export interface Table {
  head: string[];
  rows: Inline[][];
}

export interface Section {
  title: string;
  intro?: string;
  items: Item[];
  /** Shown below the intro, before the items. */
  table?: Table;
}

/** The most that the report shows of a text that a model wrote. */
export const MAX_MODEL_TEXT = 300;

/** Text that a model wrote: from outside, so always `code`, and short. The ledger's text is redacted already. */
export function modelText(text: string): Inline {
  return { code: text.length > MAX_MODEL_TEXT ? `${text.slice(0, MAX_MODEL_TEXT)}…` : text };
}

export interface Fact {
  label: string;
  value: string;
}

export function isQuiet({ commits, queued, slackUncertain, openIssues }: NightReport): boolean {
  // A quiet report has no "Needs you", so it would hide the line about Slack and an issue still open after its fix.
  return commits.length === 0 && queued === 0 && !slackUncertain && openIssues.length === 0;
}

export function count(amount: number, singular: string, plural = `${singular}s`): string {
  return `${String(amount)} ${amount === 1 ? singular : plural}`;
}

export function pullsIn({ pulls }: NightReport, state: ReportedPull["state"]): ReportedPull[] {
  return pulls.filter((pull) => pull.state === state);
}

/** A big number with a short label, on the card of the page and on the picture. */
export interface Tile {
  value: number;
  label: string;
}

/** The four tiles of a night that is not quiet. One place, so that page and picture cannot disagree. */
export function reportTiles(report: NightReport): Tile[] {
  const { commits, mutants, parked, bugs } = report;
  const waiting = count(pullsIn(report, "waiting").length, "PR");
  const merged = pullsIn(report, "merged").length;
  const authors = authorParts(commits, ["agent", "bot"]);
  const by = authors.length === 0 ? "" : `, ${authors.join(", ")}`;
  return [
    { value: commits.length, label: `${commits.length === 1 ? "commit" : "commits"} audited${by}` },
    { value: mutants.killed, label: `of ${count(mutants.generated, "mutant")} killed, ${String(mutants.killedByNewTests)} more by new tests` },
    { value: merged, label: `${merged === 1 ? "fix" : "fixes"} merged` },
    { value: bugs.length, label: `suspected ${bugs.length === 1 ? "bug" : "bugs"}, ${waiting} waiting, ${String(parked.length)} parked` },
  ];
}

/** The pitch line at the foot of the page and of the picture. */
export const PITCH = "Your agents ship all day. This checks their work all night.";

const AUTHOR_LABEL: Record<ReportedCommit["author"], string> = { human: "human", agent: "agent-written", bot: "bot", unknown: "unknown" };

/** Such as `15 human, 16 bot`. Only `agent` counts as agent-written: Renovate and Dependabot are bots. Kinds without a commit are left out. */
function authorParts(commits: readonly ReportedCommit[], kinds: readonly ReportedCommit["author"][]): string[] {
  return kinds.flatMap((kind) => {
    const amount = commits.filter(({ author }) => author === kind).length;
    return amount === 0 ? [] : [`${String(amount)} ${AUTHOR_LABEL[kind]}`];
  });
}

function commitsFact({ commits, queued }: NightReport): string {
  const authors = authorParts(commits, ["human", "agent", "bot", "unknown"]);
  const by = authors.length === 0 ? "" : ` (${authors.join(", ")})`;
  const waiting = queued > 0 ? `, ${String(queued)} not finished yet` : "";
  return `${String(commits.length)}${by}${waiting}`;
}

function mutantsFact({ mutants }: NightReport): string {
  const parts = [`${String(mutants.generated)} generated`, `${String(mutants.killed)} killed`, `${String(mutants.survived)} survived`];
  if (mutants.inconclusive > 0) parts.push(`${String(mutants.inconclusive)} inconclusive`);
  return parts.join(", ");
}

function testsFact(report: NightReport): string {
  const pulls = report.pulls.filter(({ source, state }) => source === "mutator" && state !== "suspected-bug");
  if (pulls.length === 0) return "none";
  const merged = pulls.filter(({ state }) => state === "merged").length;
  const killed = count(report.mutants.killedByNewTests, "surviving mutant");
  return `${count(pulls.length, "pull request")}, ${String(merged)} merged, killing ${killed}`;
}

/** "Fixed" only when SonarQube itself says the issue is closed. */
function issuesFact({ issues }: NightReport): string {
  const { found, confirmed, waiting, before } = issues;
  const tonight = `${String(found)} found, ${String(confirmed)} fixed and confirmed closed by SonarQube, ${String(waiting)} waiting`;
  if (before.closed + before.open === 0) return tonight;
  return `${tonight}; of the fixes merged the night before, ${String(before.closed)} confirmed closed, ${String(before.open)} still open`;
}

function budgetFact({ used }: NightReport): string {
  const minutes = count(Math.round(used.minutes), "minute");
  return `${minutes}, ${count(used.mutants, "mutant")}, ${count(used.tirionRuns, "Tirion run")}`;
}

export function tokens(amount: number): string {
  return amount < 1000 ? String(amount) : `${String(Math.round(amount / 1000))}k`;
}

/**
 * What Omega's agents used, such as `3 agent runs, 7 model calls, 41k tokens, 2 used fixed rules`. Undefined
 * without a run. No price: what `claude` reports is only a list price.
 */
export function omegaLine({ runs, calls, tokens: used, rules }: AgentsUsed): string | undefined {
  if (runs === 0) return undefined;
  return `${count(runs, "agent run")}, ${count(calls, "model call")}, ${tokens(used)} tokens, ${String(rules)} used fixed rules`;
}

/** The numbers of the night, in the order of importance to a reader. */
export function facts(report: NightReport) {
  const omega = omegaLine(report.agents);
  return {
    commits: { label: "Commits audited", value: commitsFact(report) },
    mutants: { label: "Mutants", value: mutantsFact(report) },
    tests: { label: "New tests", value: testsFact(report) },
    issues: { label: "SonarQube issues", value: issuesFact(report) },
    waiting: { label: "Pull requests waiting", value: String(pullsIn(report, "waiting").length) },
    bugs: { label: "Suspected bugs", value: String(report.bugs.length) },
    parked: { label: "Commits parked", value: String(report.parked.length) },
    ...(report.autoRetried > 0 && { autoRetried: { label: "Retried after a machine problem", value: String(report.autoRetried) } }),
    budget: { label: "Budget used", value: budgetFact(report) },
    time: { label: "Time used", value: timeUsed(report) },
    ...(omega !== undefined && { omega: { label: "Omega", value: omega } }),
  } satisfies Record<string, Fact>;
}

/** What a fix of this source delivers, in a line about its pull request. */
export const FIX_KIND = { mutator: "tests", analyst: "SonarQube fix", fuzzer: "property tests" } as const;

function pullItem({ number, url, sha, source, reason, repair, review }: ReportedPull): Item {
  const kind = FIX_KIND[source];
  const repaired: Inline[] = repair === undefined ? [] : ["; repair: ", { code: repair }];
  const reviewed: Inline[] = review === undefined ? [] : ["; second agent: ", { code: review }];
  return { line: [{ text: `#${String(number)}`, url }, ` ${kind} for `, { code: sha }, ": ", { code: reason }, ...repaired, ...reviewed] };
}

/** Fetches the pull request and runs the failing test. Undefined without a pull request. */
export function reproduceLine({ pull, command }: Pick<SuspectedBug, "pull" | "command">): string | undefined {
  if (pull === undefined) return undefined;
  const checkout = `gh pr checkout ${pull.url}`;
  return command === undefined ? checkout : `${checkout} && ${command}`;
}

function bugItem(bug: SuspectedBug): Item {
  const { sha, file, name, output, pull } = bug;
  const link: Inline[] = pull === undefined ? [] : [", see ", { text: `#${String(pull.number)}`, url: pull.url }];
  const command = reproduceLine(bug);
  return { line: [{ code: `${file}: ${name}` }, " fails on ", { code: sha }, ...link], output, ...(command !== undefined && { command }) };
}

function accuracyItems({ mutants, skippedLines, untested }: NightReport): Item[] {
  const notes: string[] = [];
  if (skippedLines > 0) notes.push(`${count(skippedLines, "changed line")} not mutated: the budget was used up.`);
  if (mutants.unattributed > 0) {
    notes.push(`${count(mutants.unattributed, "killed mutant")} may have been killed by an unstable test.`);
  }
  if (mutants.inconclusive > 0) {
    notes.push(`${count(mutants.inconclusive, "mutant")} without a result: only unstable tests failed, or the tool had an error.`);
  }
  return [
    ...notes.map((note) => ({ line: [note] })),
    ...untested.map((sha) => ({
      line: ["No mutant of ", { code: sha }, " could be tested, so nothing is known about its tests."],
    })),
  ];
}

function waitingItem({ pull, parked }: WaitingPull): Item {
  const { line } = pullItem(pull);
  return { line: ["Pull request waiting: ", ...line, ...(parked === undefined ? [] : ["; parked: ", { code: parked }])] };
}

function openIssueItem(issue: ReportedOpenIssue): Item {
  const { key, sha, rule, url } = issue;
  return { line: ["SonarQube issue still open after its fix: ", { text: key, url }, " ", { code: rule }, " at ", { code: placeOf(issue) }, " from ", { code: sha }] };
}

function hotspotItem(hotspot: ReportedHotspot): Item {
  const { key, sha, rule, vulnerabilityProbability, url } = hotspot;
  const where: Inline[] = [{ code: rule }, " at ", { code: placeOf(hotspot) }, " in ", { code: sha }];
  return { line: ["Security hotspot to review: ", { text: key, url }, ` (${vulnerabilityProbability.toLowerCase()} probability) `, ...where] };
}

const NEEDS_INTRO = {
  hotspots: "A security hotspot is code that SonarQube wants a person to review. Night Audit does not ask Tirion to change it.",
  bugs: "A suspected bug is a new test that fails on the current code. It was not edited to pass: please check who is right.",
  parked: "A parked commit is one that Night Audit gave up on and did not finish.",
  survivors: "A surviving mutant is here when it may break a scope.mustNeverBreak item and no agent called it equivalent.",
};

/** What a person must do, each problem once. Undefined when nothing needs a person. */
export function needsSection(report: NightReport): Section | undefined {
  const { bugs, pulls, parked, survivors, issues, hotspots, notes } = needsYou(report);
  const items: Item[] = [
    ...bugs.map((bug) => {
      const { line, ...blocks } = bugItem(bug);
      return { ...blocks, line: ["Suspected bug: ", ...line] };
    }),
    ...pulls.map(waitingItem),
    ...parked.map(({ sha, stage, reason }) => ({ line: ["Parked: ", { code: sha }, ` ${stage}: `, { code: reason }] })),
    ...survivors.map((survivor) => ({ line: ["Surviving mutant: ", ...survivorLine(survivor, false)] })),
    ...issues.map(openIssueItem),
    ...hotspots.map(hotspotItem),
    ...notes.map((note) => ({ line: [note] })),
  ];
  if (items.length === 0) return undefined;
  const intro = [
    ...(bugs.length > 0 ? [NEEDS_INTRO.bugs] : []),
    ...(parked.length > 0 ? [NEEDS_INTRO.parked] : []),
    ...(survivors.length > 0 ? [NEEDS_INTRO.survivors] : []),
    ...(hotspots.length > 0 ? [NEEDS_INTRO.hotspots] : []),
  ];
  return { title: "Needs you", ...(intro.length > 0 && { intro: intro.join(" ") }), items };
}

export const UNDECIDED = "undecided: the new test failed on the current code";

/** What Tirion did about a survivor. Never a verdict: failing to kill a mutant does not prove it equivalent. */
export function triedText({ triedBefore, attempts }: Pick<ReportedSurvivor, "triedBefore" | "attempts">): string {
  if (triedBefore !== undefined) return `Tirion could not kill it on an earlier night, first on ${triedBefore.slice(0, 10)}, and did not try again`;
  if (attempts === undefined) return "Tirion could not kill it";
  if (attempts === 0) return "Tirion did not get to try it";
  return `Tirion tried ${count(attempts, "time")} and could not kill it`;
}

/** Why the survivor is left. "Likely equivalent" only with the verdict of the triage agent behind it. */
function reasonParts({ equivalent, ...survivor }: ReportedSurvivor, undecided: boolean): Inline[] {
  const tried: Inline[] = [undecided ? UNDECIDED : triedText(survivor)];
  if (equivalent === undefined) return tried;
  const why: Inline[] = equivalent.trim() === "" ? [] : [": ", modelText(equivalent)];
  return ["likely equivalent (the triage agent's opinion)", ...why, "; ", ...tried];
}

/** One survivor with its reason, such as `src/a.ts:3 ... in abc1234: Tirion tried 2 times and could not kill it`. */
export function survivorLine(survivor: ReportedSurvivor, undecided: boolean): Inline[] {
  const { commit, file, line, mutator, replacement, mayBreak } = survivor;
  const where: Inline[] = [{ code: `${file}:${String(line)}` }, " ", { code: mutator }, " replaced with ", { code: replacement }];
  const breaks: Inline[] = mayBreak === undefined ? [] : ["; may break: ", modelText(mayBreak)];
  return [...where, " in ", { code: commit }, ": ", ...reasonParts(survivor, undecided), ...breaks];
}

function survivorItems(report: NightReport): Item[] {
  const withBug = commitsWithBug(report);
  return report.survivors.map((survivor) => ({ line: survivorLine(survivor, withBug.has(survivor.commit)) }));
}

function briefItem({ sha, source, reason, summary }: ReportedBrief): Item {
  if (source === "rules") return { line: [{ code: sha }, ": fixed rules (", reason === undefined ? "no reason given" : modelText(reason), ")"] };
  return { line: [{ code: sha }, ": model", ...(summary === undefined ? [] : [": ", modelText(summary)])] };
}

const AGENTS_HEAD = ["Agent", "Commits", "Model", "Fixed rules", "Guardrail blocks", "Calls", "Tokens", "Last reason for fixed rules"];

function agentRow({ name, commits, model, rules, blocked, calls, tokens: used, lastReason }: AgentRow): Inline[] {
  const numbers = [commits, model, rules, blocked, calls].map(String);
  return [name, ...numbers, tokens(used), lastReason === undefined ? "" : modelText(lastReason)];
}

/** Which agents of Omega ran, and who answered. Undefined when no agent ran. */
export function agentsSection({ agentRows }: Pick<NightReport, "agentRows">): Section | undefined {
  if (agentRows.length === 0) return undefined;
  return {
    title: "Agents",
    intro: "Who answered for each agent of Omega: a model, or the fixed rules when there was no answer. An agent that was not needed for a commit is not counted. Guardrail blocks are runs that Omega's no-secrets guardrail refused; the fixed rules decided those too.",
    items: [],
    table: { head: AGENTS_HEAD, rows: agentRows.map(agentRow) },
  };
}

function linkParts({ label, values = [], more = 0, url }: ChainLink): Inline[] {
  if (url !== undefined) return [{ text: label, url }];
  const codes = values.flatMap((value, index): Inline[] => [...(index > 0 ? [", "] : []), { code: value }]);
  return [label, ...(codes.length > 0 ? [" ", ...codes] : []), ...(more > 0 ? [` +${String(more)} more`] : [])];
}

function chainItem({ sha, source, links }: EvidenceChain): Item {
  const kind = source === undefined ? "" : ` ${FIX_KIND[source]}`;
  const parts = links.flatMap((link, index): Inline[] => [...(index > 0 ? [" -> "] : []), ...linkParts(link)]);
  return { line: [{ code: sha }, `${kind}: `, ...parts] };
}

function evidenceItems({ chains: { items, nothingFound } }: NightReport): Item[] {
  const quiet = nothingFound > 0 ? [{ line: [`${count(nothingFound, "commit")}: nothing found`] }] : [];
  return [...items.map(chainItem), ...quiet];
}

/** The details after the facts. What needs a person is in `needsSection`. Empty sections are left out. */
export function sections(report: NightReport): Section[] {
  const all: Section[] = [
    { title: "Merged", items: pullsIn(report, "merged").map(pullItem) },
    {
      title: "Evidence",
      intro: "For each fix, what the ledger has, from the finding to the decision. What it does not have reads not recorded.",
      items: evidenceItems(report),
    },
    {
      title: "Surviving mutants",
      intro:
        "No test notices these changes. Each line says why the mutant is left. A verdict of equivalence is shown only " +
        "when the triage agent gave one, and it is an opinion. That Tirion tried and failed to kill a mutant does not " +
        "prove that it is equivalent to the original code.",
      items: survivorItems(report),
    },
    {
      title: "Property tests",
      intro:
        "Tirion wrote property tests for changed functions and ran them. They are not kept, because the repository " +
        "does not have the library; only a failure that happened twice is reported, as a suspected bug.",
      items: report.fuzzed.map(({ sha, reason }) => ({ line: [{ code: sha }, ": ", { code: reason }] })),
    },
    {
      title: "Unstable tests",
      intro: "These tests gave different results on the same code and were not trusted.",
      items: report.flakyTests.map(({ file, name }) => ({ line: [{ code: `${file}: ${name}` }] })),
    },
    {
      title: "Analyst brief",
      intro: "The advice that the Analyst's agent gave Tirion for each commit, and who wrote it.",
      items: report.briefs.map(briefItem),
    },
    ...[agentsSection(report) ?? []].flat(),
    { title: "Limits of this report", items: accuracyItems(report) },
    {
      title: "Commits",
      items: report.commits.map(({ sha, subject, author }) => ({
        line: subject === "" ? [{ code: sha }, ` (${author})`] : [{ code: sha }, ` (${author}) `, { code: subject }],
      })),
    },
  ];
  return all.filter(({ items, table }) => items.length > 0 || table !== undefined);
}
