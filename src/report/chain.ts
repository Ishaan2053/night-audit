import type { LedgerView } from "../ledger/view.ts";
import type { RepairResult } from "../pipeline/repair.ts";
import type { Review } from "../review/reviewer.ts";
import {
  shortSha,
  type Fix,
  type FixSource,
  type GatekeeperResult,
  type PullEvidence,
  type PullOutcome,
  type StageResults,
} from "../pipeline/types.ts";

/**
 * One link of a chain: fixed words, then text from outside (`values`), or a link to a pull request.
 * `more` counts findings that are not named.
 */
export interface ChainLink {
  label: string;
  values?: string[];
  more?: number;
  url?: string;
}

/** The evidence of one fix, or of a parked commit without one (no `source`). */
export interface EvidenceChain {
  /** Shortened. */
  sha: string;
  source?: FixSource;
  links: ChainLink[];
}

export interface Chains {
  /** In the order of the commits. */
  items: EvidenceChain[];
  /** Finished commits without a finding, which are not parked. */
  nothingFound: number;
}

/** What `buildChains` needs of one finished commit. */
export interface ChainInput {
  sha: string;
  results: Partial<StageResults>;
}

const MAX_NAMED = 3;
const NOT_RECORDED = "not recorded";

function named(label: string, names: readonly string[]): ChainLink {
  const plural = names.length === 1 ? label : `${label}s`;
  if (names.length > MAX_NAMED) return { label: plural, values: names.slice(0, 1), more: names.length - 1 };
  return { label: plural, values: [...names] };
}

function findings(source: FixSource, { intake, mutator, analyst }: Partial<StageResults>): string[] {
  if (source === "mutator") return (mutator?.survivors ?? []).map(({ file, line }) => `${file}:${String(line)}`);
  if (source === "fuzzer") return (intake?.files ?? []).filter(({ ranges }) => ranges.length > 0).map(({ path }) => path);
  // `lines` is missing for an issue about a whole file, and after a round trip through JSON.
  return (analyst?.issues ?? []).map(({ path, lines }) => (lines === undefined ? path : `${path}:${String(lines.start)}`));
}

const FINDING_LABEL = { mutator: "survivor", analyst: "SonarQube issue", fuzzer: "changed file" } as const;

function findingLink(source: FixSource, names: readonly string[]): ChainLink {
  if (names.length === 0) return { label: `finding ${NOT_RECORDED}` };
  return named(FINDING_LABEL[source], names);
}

function tirionLink({ sessions }: Fix): ChainLink {
  return sessions === undefined || sessions.length === 0 ? { label: `Tirion session ${NOT_RECORDED}` } : { label: "Tirion", values: sessions };
}

/** The Gatekeeper's result, also of a parked step, which has it only in newer ledgers. */
function gatekeeperOf(view: LedgerView, sha: string): Partial<GatekeeperResult> | undefined {
  const status = view.status(`${sha}:gatekeeper`);
  if (status.state !== "done" && status.state !== "parked") return undefined;
  // Only the Gatekeeper records this key, so its type is known.
  return status.result as unknown as Partial<GatekeeperResult> | undefined;
}

function parkedReason(view: LedgerView, sha: string, stage: string): string | undefined {
  const status = view.status(`${sha}:${stage}`);
  return status.state === "parked" ? status.reason : undefined;
}

function repairLink(view: LedgerView, sha: string, source: FixSource): ChainLink[] {
  const status = view.effectStatus(`${sha}:${source}:repair`);
  if (status.state !== "done") return [];
  // Only `repairFix` records this key.
  const { state, brief } = status.result as unknown as RepairResult;
  const repaired: ChainLink = { label: state === "fixed" ? "repaired once" : "one repair tried" };
  // Missing without agents and in older ledgers.
  return brief === undefined ? [repaired] : [{ label: `repair brief: ${brief.use.source}` }, repaired];
}

/** Never guessed: what was not read is `not recorded`, and after red CI the gate was not asked. */
function checksLinks({ checks, gate }: PullEvidence): ChainLink[] {
  const gateLink: ChainLink = { label: gate === undefined ? `gate ${NOT_RECORDED}` : `gate ${gate.status}` };
  if (checks === undefined) return [{ label: `CI ${NOT_RECORDED}` }, gateLink];
  const namesIn = (state: string): string[] => checks.filter((check) => check.state === state).map(({ name }) => name);
  const [failed, pending] = [namesIn("failed"), namesIn("pending")];
  if (failed.length > 0) return [{ label: "CI failed:", values: failed }, { label: "gate not asked" }];
  if (pending.length > 0) return [{ label: "CI pending:", values: pending }, gateLink];
  if (checks.length === 0) return [{ label: "CI had no checks" }, gateLink];
  return [{ label: checks.some(({ state }) => state === "passed") ? "CI passed" : "CI ran no check" }, gateLink];
}

function decisionLink(view: LedgerView, sha: string, source: FixSource, outcome: PullOutcome | undefined): ChainLink {
  const reason = outcome === undefined ? [] : [outcome.reason];
  if (view.effectStatus(`${sha}:${source}:merge`).state === "done") {
    // SonarQube was not asked again after the merge, so the issues are not known to be fixed.
    return { label: source === "analyst" ? "fix merged:" : "merged:", values: reason };
  }
  if (outcome !== undefined) return { label: outcome.action === "park" ? "parked:" : "waiting:", values: reason };
  const parked = parkedReason(view, sha, "gatekeeper");
  return parked === undefined ? { label: `decision ${NOT_RECORDED}` } : { label: "parked:", values: [parked] };
}

function pullLinks(view: LedgerView, sha: string, source: FixSource): ChainLink[] {
  const opened = view.effectStatus(`${sha}:${source}:pr`);
  if (opened.state !== "done") {
    const parked = parkedReason(view, sha, "gatekeeper");
    return [parked === undefined ? { label: `pull request ${NOT_RECORDED}` } : { label: "parked:", values: [parked] }];
  }
  // Only `PullRequests.create` records this key.
  const { number, url } = opened.result as unknown as { number: number; url: string };
  return [{ label: `#${String(number)}`, url }, ...repairLink(view, sha, source)];
}

/** What the second agent said. The review is of the version that the Fixer made, so not of a repair. */
export function describeReview(review: Review | undefined, isRepaired: boolean): string | undefined {
  if (review === undefined) return undefined;
  const said = review.state === "unavailable" ? `not reviewed: ${review.reason}` : `${review.state}: ${review.reason}`;
  const text = review.rounds >= 2 ? `${said} (after one send-back)` : said;
  return isRepaired ? `${text} (of the version before the repair)` : text;
}

function reviewLink(view: LedgerView, sha: string, { source, review }: Extract<Fix, { state: "ready" }>): ChainLink[] {
  const text = describeReview(review, view.effectStatus(`${sha}:${source}:repair`).state === "done");
  return text === undefined ? [] : [{ label: "second agent:", values: [text] }];
}

function outcomeLinks(view: LedgerView, sha: string, fix: Fix): ChainLink[] {
  switch (fix.state) {
    case "none":
      return [{ label: "Tirion found nothing it could change:", values: [fix.reason] }];
    case "parked":
      return [{ label: "parked:", values: [fix.reason] }];
    case "suspected-bug": {
      const pull = pullLinks(view, sha, fix.source).filter(({ url }) => url !== undefined);
      return [...pull, { label: "suspected bug, waits for you" }];
    }
    case "ready": {
      const pull = pullLinks(view, sha, fix.source);
      if (pull[0]?.url === undefined) return pull;
      const outcome = gatekeeperOf(view, sha)?.pulls?.find((candidate) => candidate.source === fix.source);
      return [...pull, ...reviewLink(view, sha, fix), ...checksLinks(outcome ?? {}), decisionLink(view, sha, fix.source, outcome)];
    }
  }
}

/** How often the Analyst's agent called the SonarQube MCP server. None without a brief, or in an older ledger. */
function sonarLinks({ analyst }: Partial<StageResults>): ChainLink[] {
  const calls = analyst?.brief?.sonarCalls as unknown[] | undefined;
  if (calls === undefined) return [];
  return [{ label: `SonarQube MCP: ${String(calls.length)} ${calls.length === 1 ? "call" : "calls"}` }];
}

function fixChain(view: LedgerView, { sha, results }: ChainInput, fix: Fix): EvidenceChain | undefined {
  const names = findings(fix.source, results);
  // The Fixer had nothing to do for this source. Property tests without a finding have their own section.
  if (fix.state === "none" && (names.length === 0 || fix.source === "fuzzer")) return undefined;
  const short = shortSha(sha);
  const step = { label: "Omega step", values: [`${short}-fixer`] };
  const links = [findingLink(fix.source, names), ...sonarLinks(results), step, tirionLink(fix)];
  return { sha: short, source: fix.source, links: [...links, ...outcomeLinks(view, sha, fix)] };
}

function commitChains(view: LedgerView, commit: ChainInput): EvidenceChain[] {
  const chains = (commit.results.fixer?.fixes ?? []).flatMap((fix) => fixChain(view, commit, fix) ?? []);
  if (chains.length > 0) return chains;
  const parked = view.parked().find(({ sha }) => sha === commit.sha);
  if (parked === undefined) return [];
  return [{ sha: shortSha(commit.sha), links: [{ label: `parked at ${parked.stage}:`, values: [parked.reason] }] }];
}

/**
 * For each fix of the finished commits, the evidence from finding to decision, all from the ledger.
 * A chain ends at the first missing link and says why.
 */
export function buildChains(view: LedgerView, commits: readonly ChainInput[]): Chains {
  const perCommit = commits.map((commit) => commitChains(view, commit));
  return { items: perCommit.flat(), nothingFound: perCommit.filter((chains) => chains.length === 0).length };
}
