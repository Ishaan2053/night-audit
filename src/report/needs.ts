import type { NightReport, ReportedPull, SuspectedBug } from "./build.ts";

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
  return { bugs: report.bugs, pulls, parked, notes: report.slackUncertain ? [SLACK_UNCERTAIN] : [] };
}

/** How many items `needsYou` has. */
export function needsCount({ bugs, pulls, parked, notes }: NeedsYou): number {
  return bugs.length + pulls.length + parked.length + notes.length;
}
