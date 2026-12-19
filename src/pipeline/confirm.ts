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
const CONFIRMED_KEY = /^([^:\s]+):([^:\s]+):confirmed$/;
const MERGE_KEY = /^([^:\s]+):analyst:merge$/;

/** Effect `<night>:<issue key>:confirmed`: SonarQube is asked about an issue once per night. */
export function confirmationKey(night: string, key: string): EffectKey {
  return `${night}:${key}:confirmed`;
}

/** Every answer in the entries, oldest first. */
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
  issue: SonarIssue;
}

/** The issues of the SonarQube fixes that were merged on one of these nights, each once. */
function mergedFixes({ ledger }: ConfirmDeps, nights: ReadonlySet<string>): Candidate[] {
  const found = new Map<string, Candidate>();
  for (const entry of ledger.entries()) {
    const sha = entry.type === "effect" && entry.state === "done" ? MERGE_KEY.exec(entry.key)?.[1] : undefined;
    const merged = nightOf(entry.at);
    if (sha === undefined || !nights.has(merged)) continue;
    const fix = lastFixerResult(ledger, sha)?.fixes.find(({ source }) => source === "analyst");
    if (fix?.state !== "ready") continue;
    for (const issue of fix.issues) if (PART.test(issue.key)) found.set(issue.key, { sha, merged, issue });
  }
  return [...found.values()];
}

function confirmationOf(deps: ConfirmDeps, { sha, merged, issue }: Candidate, state: IssueState): Confirmation {
  const { key, rule, path, lines } = issue;
  const url = issueUrl(deps.config.sonar.projectKey, key);
  return { state, sha, merged, url, rule, path, ...(lines !== undefined && { line: lines.start }) };
}

/**
 * Asks SonarQube about every issue with a fix merged this night or the night before that it has not
 * confirmed closed yet, and records each answer. An issue is asked once per night. Without an answer
 * nothing is recorded, so the next run asks again: the report does not depend on it.
 */
export async function confirmFixes(deps: ConfirmDeps): Promise<void> {
  const { ledger, sonar, clock, log, redact = createRedactor() } = deps;
  const night = nightOf(clock.now());
  const closed = new Set(recordedConfirmations(ledger.entries()).flatMap(({ key, state }) => (state === "closed" ? [key] : [])));
  const candidates = mergedFixes(deps, new Set([night, previousNight(night)])).filter(
    ({ issue: { key } }) => !closed.has(key) && ledger.effectStatus(confirmationKey(night, key)).state !== "done",
  );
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
    // Nothing outside changes, so an interrupted try simply records the answer.
    await ledger.once(confirmationKey(night, candidate.issue.key), () => confirmation, () => ({ happened: false }));
  }
  const count = (state: IssueState): number => candidates.filter(({ issue }) => states.get(issue.key) === state).length;
  log(`reporter: SonarQube says of ${String(candidates.length)} fixed issues: ${String(count("closed"))} closed, ${String(count("open"))} open`);
}
