import type { NightReport, ReportedHotspot, ReportedOpenIssue, ReportedPull, ReportedSurvivor, SuspectedBug } from "./build.ts";

type Parked = NightReport["parked"][number];

export interface WaitingPull {
  pull: ReportedPull;
  /** Why the commit was parked, when the Gatekeeper parked it for this pull request. */
  parked?: string;
}

/** What a person must look at, each problem once. */
export interface NeedsYou {
  bugs: SuspectedBug[];
  pulls: WaitingPull[];
  parked: Parked[];
  /** Survivors that may break a `mustNeverBreak` item and that no agent called equivalent. */
  survivors: ReportedSurvivor[];
  /** SonarQube issues still open after their fix was merged. */
  issues: ReportedOpenIssue[];
  /** New security hotspots on changed lines: only a person can review them. */
  hotspots: ReportedHotspot[];
  /** Fixed lines about the outputs of the night, such as the Slack message. */
  notes: string[];
}

/** A try to post was interrupted. It is not sent again: a missing message is better than two. */
export const SLACK_UNCERTAIN = "The Slack message may not have been posted; check the channel.";

/** The Gatekeeper joins its problems with `; `, each starting with the URL of its pull request. */
const SEPARATOR = "; ";

function prefixOf(url: string): string {
  return `${url}: `;
}

/** Commits whose new tests failed on the current code. A failing property test says nothing about the mutants. */
export function commitsWithBug({ bugs }: Pick<NightReport, "bugs">): Set<string> {
  return new Set(bugs.filter(({ source }) => source !== "fuzzer").map(({ sha }) => sha));
}

/** A survivor of a commit with a suspected bug is undecided, and that bug is listed already. */
function survivorsForYou(report: NightReport): ReportedSurvivor[] {
  const withBug = commitsWithBug(report);
  return report.survivors.filter(({ mayBreak, equivalent, commit }) => mayBreak !== undefined && equivalent === undefined && !withBug.has(commit));
}


/**
 * A parked commit whose reason is only a suspected bug appears as that bug; one with a waiting pull
 * request appears as the pull request, with the reason. What is left of the reason stays parked.
 */
export function needsYou(report: NightReport): NeedsYou {
  const bugPulls = report.bugs.flatMap(({ sha, pull }) => (pull === undefined ? [] : [{ sha, url: pull.url }]));
  const waiting = report.pulls.filter(({ state }) => state === "waiting");
  const reasons = new Map<ReportedPull, string[]>();
  const ownedBy = (sha: string, part: string) => ({ sha: owner, url }: { sha: string; url: string }) =>
    owner === sha && part.startsWith(prefixOf(url));
  const parked = report.parked.flatMap((item) => {
    // Only the Gatekeeper parks for a pull request.
    if (item.stage !== "gatekeeper") return [item];
    const left = item.reason.split(SEPARATOR).filter((part) => {
      const pull = waiting.find(ownedBy(item.sha, part));
      if (pull === undefined) return !bugPulls.some(ownedBy(item.sha, part));
      reasons.set(pull, [...(reasons.get(pull) ?? []), part.slice(prefixOf(pull.url).length)]);
      return false;
    });
    return left.length === 0 ? [] : [{ ...item, reason: left.join(SEPARATOR) }];
  });
  const pulls = waiting.map((pull) => {
    const reason = reasons.get(pull);
    return reason === undefined ? { pull } : { pull, parked: reason.join(SEPARATOR) };
  });
  const notes = report.slackUncertain ? [SLACK_UNCERTAIN] : [];
  const { openIssues: issues, hotspots } = report;
  return { bugs: report.bugs, pulls, parked, survivors: survivorsForYou(report), issues, hotspots, notes };
}

/** How many items `needsYou` has. */
export function needsCount({ bugs, pulls, parked, survivors, issues, hotspots, notes }: NeedsYou): number {
  return [bugs, pulls, parked, survivors, issues, hotspots, notes].reduce((total, items) => total + items.length, 0);
}

/** Such as `src/a.ts:3`, or only the path for an item about the whole file. */
export function placeOf({ path, line }: { path: string; line?: number | undefined }): string {
  return line === undefined ? path : `${path}:${String(line)}`;
}
