import type { AgentsUsed, NightReport, ReportedCommit, ReportedPull, SuspectedBug } from "./build.ts";
import type { ChainLink, EvidenceChain } from "./chain.ts";
import { needsYou, type WaitingPull } from "./needs.ts";
import { timeUsed } from "./time.ts";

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

export interface Section {
  title: string;
  intro?: string;
  items: Item[];
}

export interface Fact {
  label: string;
  value: string;
}

export function isQuiet({ commits, queued }: NightReport): boolean {
  return commits.length === 0 && queued === 0;
}

export function count(amount: number, singular: string, plural = `${singular}s`): string {
  return `${String(amount)} ${amount === 1 ? singular : plural}`;
}

export function pullsIn({ pulls }: NightReport, state: ReportedPull["state"]): ReportedPull[] {
  return pulls.filter((pull) => pull.state === state);
}

function commitsFact({ commits, queued }: NightReport): string {
  const by = (author: ReportedCommit["author"]): number => commits.filter((commit) => commit.author === author).length;
  const authors = [`${String(by("agent"))} agent-written`, `${String(by("human"))} human`];
  if (by("unknown") > 0) authors.push(`${String(by("unknown"))} unknown`);
  const waiting = queued > 0 ? `, ${String(queued)} not finished yet` : "";
  return `${String(commits.length)} (${authors.join(", ")})${waiting}`;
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

function issuesFact({ issues }: NightReport): string {
  const { found, fixMerged, fixWaiting } = issues;
  // Not "fixed": SonarQube was not asked again after the merge.
  return `${String(found)} found, ${String(fixMerged)} with a fix merged, ${String(fixWaiting)} with a fix waiting`;
}

function budgetFact({ used }: NightReport): string {
  const minutes = count(Math.round(used.minutes), "minute");
  return `${minutes}, ${count(used.mutants, "mutant")}, ${count(used.tirionRuns, "Tirion run")}`;
}

function tokens(amount: number): string {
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
    budget: { label: "Budget used", value: budgetFact(report) },
    time: { label: "Time used", value: timeUsed(report) },
    ...(omega !== undefined && { omega: { label: "Omega", value: omega } }),
  } satisfies Record<string, Fact>;
}

function pullItem({ number, url, sha, source, reason, repair, review }: ReportedPull): Item {
  const kind = source === "mutator" ? "tests" : "SonarQube fix";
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

const NEEDS_INTRO = {
  bugs: "A suspected bug is a new test that fails on the current code. It was not edited to pass: please check who is right.",
  parked: "A parked commit is one that Night Audit gave up on and did not finish.",
};

/** What a person must do, each problem once. Undefined when nothing needs a person. */
export function needsSection(report: NightReport): Section | undefined {
  const { bugs, pulls, parked } = needsYou(report);
  const items: Item[] = [
    ...bugs.map((bug) => {
      const { line, ...blocks } = bugItem(bug);
      return { ...blocks, line: ["Suspected bug: ", ...line] };
    }),
    ...pulls.map(waitingItem),
    ...parked.map(({ sha, stage, reason }) => ({ line: ["Parked: ", { code: sha }, ` ${stage}: `, { code: reason }] })),
  ];
  if (items.length === 0) return undefined;
  const intro = [...(bugs.length > 0 ? [NEEDS_INTRO.bugs] : []), ...(parked.length > 0 ? [NEEDS_INTRO.parked] : [])];
  return { title: "Needs you", ...(intro.length > 0 && { intro: intro.join(" ") }), items };
}

function survivorItems({ survivors, bugs }: NightReport): Item[] {
  const withBug = new Set(bugs.map(({ sha }) => sha));
  return survivors.map(({ commit, file, line, mutator, replacement }) => {
    const undecided = withBug.has(commit) ? [" (undecided: the new test failed on the current code)"] : [];
    return {
      line: [{ code: `${file}:${String(line)}` }, " ", { code: mutator }, " replaced with ", { code: replacement }, " in ", { code: commit }, ...undecided],
    };
  });
}

function linkParts({ label, values = [], more = 0, url }: ChainLink): Inline[] {
  if (url !== undefined) return [{ text: label, url }];
  const codes = values.flatMap((value, index): Inline[] => [...(index > 0 ? [", "] : []), { code: value }]);
  return [label, ...(codes.length > 0 ? [" ", ...codes] : []), ...(more > 0 ? [` +${String(more)} more`] : [])];
}

const CHAIN_KIND = { mutator: "tests", analyst: "SonarQube fix" } as const;

function chainItem({ sha, source, links }: EvidenceChain): Item {
  const kind = source === undefined ? "" : ` ${CHAIN_KIND[source]}`;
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
        "No test notices these changes. Those that Tirion tried to kill are likely equivalent to the original code, " +
        "except those marked undecided.",
      items: survivorItems(report),
    },
    {
      title: "Unstable tests",
      intro: "These tests gave different results on the same code and were not trusted.",
      items: report.flakyTests.map(({ file, name }) => ({ line: [{ code: `${file}: ${name}` }] })),
    },
    { title: "Limits of this report", items: accuracyItems(report) },
    {
      title: "Commits",
      items: report.commits.map(({ sha, subject, author }) => ({
        line: subject === "" ? [{ code: sha }, ` (${author})`] : [{ code: sha }, ` (${author}) `, { code: subject }],
      })),
    },
  ];
  return all.filter(({ items }) => items.length > 0);
}
