import type { MergeResult } from "../git/github.ts";
import type { EffectKey, LedgerEntry } from "../ledger/entries.ts";
import { nightOf, previousNight } from "../report/night.ts";
import { createRedactor } from "../report/redact.ts";
import type { IssueState } from "../sonar/client.ts";
import type { SonarIssue } from "../sonar/issues.ts";
import { issueUrl } from "../sonar/links.ts";
import { describeError } from "./failure.ts";
import { lastFixerResult, type PipelineDeps } from "./types.ts";

export type ConfirmDeps = Pick<PipelineDeps, "ledger" | "sonar" | "clock" | "log" | "config" | "redact">;

/** What SonarQube said about an issue whose fix was merged. A type alias, so that the ledger can store it. */
export type Confirmation = {
  state: IssueState;
  /** The audited commit. */
  sha: string;
  /** The night on which the fix was merged. */
  merged: string;
  url: string;
  rule: string;
  path: string;
  /** Missing for an issue about a whole file. */
  line?: number;
};

/** A confirmation as recorded on a night. */
export interface RecordedConfirmation extends Confirmation {
  night: string;
  key: string;
}

const PART = /^[^:\s]+$/;
/** How long the report waits for SonarQube's analysis of the last merge. */
export const CONFIRM_WAIT_MS = 10 * 60_000;

const CONFIRMED_KEY = /^([^:\s]+):([^:\s]+):confirmed(?:-\d+)?$/;
const MERGE_KEY = /^([^:\s]+):analyst:merge$/;

/** Effect `<night>:<issue key>:confirmed` for the first answer of a night, then `...:confirmed-2` and so on. */
export function confirmationKey(night: string, key: string, count = 1): EffectKey {
  return count === 1 ? `${night}:${key}:confirmed` : `${night}:${key}:confirmed-${String(count)}`;
}

/** Every answer in the entries, oldest first: the last one about an issue is what holds. */
export function recordedConfirmations(entries: readonly LedgerEntry[]): RecordedConfirmation[] {
  return entries.flatMap((entry) => {
    if (entry.type !== "effect" || entry.state !== "done") return [];
    const match = CONFIRMED_KEY.exec(entry.key);
    if (match === null) return [];
    const [, night = "", key = ""] = match;
    // Only `confirmFixes` records these keys.
    return [{ ...(entry.result as unknown as Confirmation), night, key }];
  });
}

interface Candidate {
  sha: string;
  merged: string;
  mergeCommit: string;
  issue: SonarIssue;
}

/** The issues of the SonarQube fixes that were merged on one of these nights, each once, the newest merge last. */
function mergedFixes({ ledger }: ConfirmDeps, nights: ReadonlySet<string>): Candidate[] {
  const found = new Map<string, Candidate>();
  for (const entry of ledger.entries()) {
    if (entry.type !== "effect" || entry.state !== "done") continue;
    const sha = MERGE_KEY.exec(entry.key)?.[1];
    const merged = nightOf(entry.at);
    if (sha === undefined || !nights.has(merged)) continue;
    const fix = lastFixerResult(ledger, sha)?.fixes.find(({ source }) => source === "analyst");
    if (fix?.state !== "ready") continue;
    // Only `PullRequests.squashMerge` records this key.
    const { mergeCommit } = entry.result as unknown as MergeResult;
    for (const issue of fix.issues) {
      if (!PART.test(issue.key)) continue;
      // Deleted first, so that the issue moves to the end.
      found.delete(issue.key);
      found.set(issue.key, { sha, merged, mergeCommit, issue });
    }
  }
  return [...found.values()];
}

function confirmationOf(deps: ConfirmDeps, { sha, merged, issue }: Candidate, state: IssueState): Confirmation {
  const { key, rule, path, lines } = issue;
  const url = issueUrl(deps.config.sonar.projectKey, key);
  return { state, sha, merged, url, rule, path, ...(lines !== undefined && { line: lines.start }) };
}

/** The issues that SonarQube confirmed closed, on any night. That answer is final. */
function closedIssues({ ledger }: ConfirmDeps): Set<string> {
  return new Set(recordedConfirmations(ledger.entries()).flatMap(({ key, state }) => (state === "closed" ? [key] : [])));
}

/** Records the answer, unless it is the same as the last one of the night about this fix. */
async function record({ ledger }: ConfirmDeps, night: string, key: string, confirmation: Confirmation): Promise<void> {
  const answers = recordedConfirmations(ledger.entries()).filter((answer) => answer.night === night && answer.key === key);
  const last = answers.at(-1);
  if (last?.state === confirmation.state && last.sha === confirmation.sha) return;
  // Nothing outside changes, so an interrupted try simply records the answer.
  await ledger.once(confirmationKey(night, key, answers.length + 1), () => confirmation, () => ({ happened: false }));
}

/**
 * Asks SonarQube about every issue with a fix merged this night or the night before that it has not
 * confirmed closed yet, and records each answer that is new. Only `closed` is final: after any other
 * answer, or none, the next call asks again. The report does not depend on it.
 */
export async function confirmFixes(deps: ConfirmDeps): Promise<void> {
  const { sonar, clock, log, redact = createRedactor() } = deps;
  const night = nightOf(clock.now());
  const closed = closedIssues(deps);
  const candidates = mergedFixes(deps, new Set([night, previousNight(night)])).filter(({ issue }) => !closed.has(issue.key));
  if (candidates.length === 0) return;
  let states: Map<string, IssueState>;
  try {
    states = await sonar.issueStates(candidates.map(({ issue }) => issue.key));
  } catch (error) {
    log(`reporter: SonarQube was not asked about the fixed issues: ${redact(describeError(error))}`);
    return;
  }
  for (const candidate of candidates) {
    const confirmation = confirmationOf(deps, candidate, states.get(candidate.issue.key) ?? "unknown");
    await record(deps, night, candidate.issue.key, confirmation);
  }
  const count = (state: IssueState): number => candidates.filter(({ issue }) => states.get(issue.key) === state).length;
  log(`reporter: SonarQube says of ${String(candidates.length)} fixed issues: ${String(count("closed"))} closed, ${String(count("open"))} open`);
}

/**
 * `confirmFixes` for the call right before the report. While an issue fixed this night is not confirmed
 * closed, it first waits for SonarQube's analysis of the newest merge, which covers the earlier ones.
 * Without that analysis it asks anyway.
 */
export async function confirmFixesForReport(deps: ConfirmDeps): Promise<void> {
  const { sonar, clock, log, config, redact = createRedactor() } = deps;
  const fixes = mergedFixes(deps, new Set([nightOf(clock.now())]));
  const closed = closedIssues(deps);
  const newest = fixes.at(-1);
  if (newest !== undefined && fixes.some(({ issue }) => !closed.has(issue.key))) {
    try {
      await sonar.waitForAnalysis({ branch: config.mainBranch }, newest.mergeCommit, CONFIRM_WAIT_MS);
    } catch (error) {
      log(`report: asking about the fixed issues without the analysis of the last merge: ${redact(describeError(error))}`);
    }
  }
  await confirmFixes(deps);
}
