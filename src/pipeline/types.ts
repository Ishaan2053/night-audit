import type { TraceSink } from "@future-agi/omega-core";
import type { Baseline, FileRanges, LanguageAdapter, Mutant, SkippedRange } from "../adapters/types.ts";
import type { AnalystBrief } from "../agents/analyst-brief.ts";
import type { MutantMemory } from "../agents/mutant-memory.ts";
import type { AgentRunner, AgentUse } from "../agents/run-agent.ts";
import type { Triage } from "../agents/triage.ts";
import type { Clock } from "../clock.ts";
import type { NightAuditConfig } from "../config/schema.ts";
import type { AuthorKind } from "../git/authorship.ts";
import type { Git } from "../git/command.ts";
import type { PullRequests } from "../git/github.ts";
import type { CommitStage, FailureCause, StepKey } from "../ledger/entries.ts";
import type { Ledger } from "../ledger/ledger.ts";
import type { LedgerView } from "../ledger/view.ts";
import type { Reviewer, Review } from "../review/reviewer.ts";
import type { QualityGate, SonarClient } from "../sonar/client.ts";
import type { SonarHotspot } from "../sonar/hotspots.ts";
import type { SonarIssue } from "../sonar/issues.ts";
import type { SonarMcp } from "../sonar/mcp.ts";
import type { TirionRequest, TirionRun } from "../tirion/run.ts";
import type { CommitBudget, MergeDecision, MutantAttempts } from "./guardrails.ts";

export { COMMIT_STAGES, type CommitStage } from "../ledger/entries.ts";

/** Everything the pipeline needs from outside. Tests replace these with fakes. */
export interface PipelineDeps {
  config: NightAuditConfig;
  /** The audited repository. Its checkout is never changed; `origin` is the fork on GitHub. */
  git: Git;
  ledger: Ledger;
  clock: Clock;
  log: (line: string) => void;
  pulls: Pick<PullRequests, "create" | "readChecks" | "squashMerge" | "jobLog" | "comment" | "addLabels" | "requestReviewers">;
  sonar: Pick<SonarClient, "waitForAnalysis" | "newIssues" | "qualityGate" | "issueStates" | "newHotspots">;
  tirion: (request: TirionRequest) => Promise<TirionRun>;
  adapters: Pick<LanguageAdapter, "detect">;
  /** Asks a model for advice. Without it, only the fixed rules decide. */
  agents?: AgentRunner;
  /** A second agent that reads each `ready` fix. It only advises. Without it, no fix is reviewed. */
  reviewer?: Reviewer;
  /** Opens a client of the SonarQube MCP server, for the tools of the Analyst's agent. */
  sonarMcp?: () => SonarMcp;
  /**
   * Whether the run should start nothing new. A commit that was begun is finished, unless the model
   * provider refuses: then it stays in the queue. Without it, never.
   */
  timeUp?: () => boolean;
  /** Queue every commit of `main` after this revision, not only those after the newest queued one. */
  since?: string;
  /** Receives the events of the Omega workflow. Without it, they stay in memory. */
  trace?: TraceSink;
  /** Removes the secrets of the run from text that came from outside. Without it, `createRedactor()`. */
  redact?: (text: string) => string;
  /** Mutants that Tirion could not kill on earlier nights. Without it, every survivor is tried. */
  memory?: MutantMemory;
}

export interface StageContext {
  deps: PipelineDeps;
  sha: string;
  key: StepKey;
  /** How often this step was started, counting this time. More than 1 after a kill or a retry. */
  attempt: number;
}

export interface IntakeResult {
  subject: string;
  author: AuthorKind;
  /** The head of `main` at intake. All stages work on this commit, also when `main` moves on. */
  base: string;
  /** Changed files in scope, with the lines that came from the commit as numbered in `base`. */
  files: FileRanges[];
}

export interface AnalystResult {
  issues: SonarIssue[];
  /**
   * How many issues `sonar.minSeverity` and `sonar.ignoreRules` kept out of `issues`. Missing when there
   * were none, and in older ledgers.
   */
  leftOut?: number;
  /** New security hotspots on the lines of the commit, for a person to review. Missing in older ledgers. */
  hotspots?: SonarHotspot[];
  /** The agents that were asked. Missing when there were none, and in older ledgers. */
  agents?: AgentUse[];
  /** Advice for Tirion. Missing when no agent was asked, and in older ledgers. */
  brief?: AnalystBrief;
}

export interface MutatorResult {
  baseline: Baseline;
  counts: { killed: number; survived: number; flakyKills: number; errors: number; unattributed: number };
  survivors: Mutant[];
  skipped: SkippedRange[];
  used: CommitBudget;
}

/**
 * The stage that found the problem. Names the branch and the effects of its fix. `fuzzer` is the last
 * job of the Fixer: property tests for changed functions, only when `fuzz.enabled`.
 */
export type FixSource = "analyst" | "mutator" | "fuzzer";

export interface FixCommit {
  branch: string;
  /** The commit to push. */
  head: string;
}

/** A new test that failed on the current code. */
export interface FailedTest {
  file: string;
  name: string;
  output: string;
  /** Installs and runs the test's file. Missing in older ledgers and when the path is not safe on one line. */
  command?: string;
}

/**
 * How often Tirion tried to kill each survivor, by `mutantKey`. Only for the tests of the Mutator, and
 * missing in older ledgers.
 */
interface Attempted {
  attempts?: MutantAttempts;
}

export type FixOutcome =
  | ({ state: "none"; reason: string } & Attempted)
  | ({
      state: "ready";
      killed: Mutant[];
      unkilled: Mutant[];
      issues: SonarIssue[];
      note: string;
      /** What the second agent said. Missing without a reviewer, and in older ledgers. */
      review?: Review;
    } & FixCommit &
      Attempted)
  /** A correct-looking test fails on the current code. It goes into a pull request that is never merged. */
  | ({ state: "suspected-bug"; failures: FailedTest[] } & FixCommit)
  /** `cause` is missing in older ledgers and when it is not known. */
  | { state: "parked"; reason: string; cause?: FailureCause };

export type Fix = {
  source: FixSource;
  /**
   * The Tirion sessions that worked on the fix, each once. The one used last is at the end. Missing
   * when there was none, and in older ledgers.
   */
  sessions?: string[];
} & FixOutcome;

export interface FixerResult {
  fixes: Fix[];
  used: CommitBudget;
  /** See `AnalystResult`. */
  agents?: AgentUse[];
  /** Advice on the surviving mutants. Missing when no agent was asked, and in older ledgers. */
  triage?: Triage;
  /**
   * Survivors that were not tried again: Tirion could not kill them on an earlier night. `key` is the
   * `mutantKey`. Missing when there were none, and in older ledgers.
   */
  remembered?: { key: string; firstSeen: string }[];
}

/** What the decision about a pull request was based on. Older ledgers do not have it. */
export interface PullEvidence {
  /** As read last. Missing when CI was not looked at. */
  checks?: { name: string; state: string }[];
  /** Missing when SonarQube was not asked, such as after red CI. That is not the status `none`. */
  gate?: QualityGate;
}

export interface PullOutcome extends PullEvidence {
  source: FixSource;
  number: number;
  url: string;
  action: MergeDecision["action"];
  reason: string;
  mergeCommit?: string;
  /** What the one repair by Tirion led to. Missing when there was none. */
  repair?: string;
}

export interface GatekeeperResult {
  pulls: PullOutcome[];
}

export interface StageResults {
  intake: IntakeResult;
  analyst: AnalystResult;
  mutator: MutatorResult;
  fixer: FixerResult;
  gatekeeper: GatekeeperResult;
}

/** The recorded result of an earlier stage of the same commit. */
export function resultOf<S extends CommitStage>({ deps, sha }: StageContext, stage: S): StageResults[S] {
  const status = deps.ledger.status(`${sha}:${stage}`);
  if (status.state !== "done") throw new Error(`the ${stage} stage has no result`);
  // Only that stage records this key, so its type is known.
  return status.result as unknown as StageResults[S];
}

/** What the Fixer recorded last for a commit. After a retry, only the list of entries still has it. */
export function lastFixerResult(ledger: LedgerView, sha: string): FixerResult | undefined {
  const key = `${sha}:fixer`;
  const entry = ledger.entries().findLast((candidate) => candidate.type === "step" && candidate.key === key && candidate.state === "done");
  // Only the Fixer records this key, so its type is known.
  return entry !== undefined && "result" in entry ? (entry.result as unknown as FixerResult) : undefined;
}

export function shortSha(sha: string): string {
  return sha.slice(0, 7);
}
