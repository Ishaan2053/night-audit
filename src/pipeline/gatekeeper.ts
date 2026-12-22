import { inMinutes } from "../clock.ts";
import { diffFiles, touchedPaths } from "../git/diff.ts";
import type { PullRequestChecks, PullRequestRef } from "../git/github.ts";
import type { JsonValue } from "../ledger/entries.ts";
import { ciWaitMs } from "./analyst.ts";
import { detectAdapter } from "./checkout.ts";
import { classifyFailure, describeError, StepFailure, type Failure } from "./failure.ts";
import type { ReadyFix } from "./fix-checks.ts";
import { collectFailure, type GateFailure } from "./gate-failure.ts";
import { decideMerge, type CommitBudget, type MergeDecision } from "./guardrails.ts";
import { askReviewers, labelPull, type FixPull } from "./pull-people.ts";
import { pullText, type PushedFix } from "./pull-text.ts";
import { commentRetried, isRepairOf, isRetriedFix, pushFix } from "./push-fix.ts";
import { retryRemote } from "./remote-retry.ts";
import { hasRepairBudget, isRed, recordedRepair, repairFix, type RepairResult } from "./repair.ts";
import { missingChecks, relevantChecks } from "./required-checks.ts";
import {
  resultOf,
  shortSha,
  type Fix,
  type GatekeeperResult,
  type PipelineDeps,
  type PullEvidence,
  type PullOutcome,
  type StageContext,
} from "./types.ts";

const POLL_MS = 20_000;

/** Why a fix cannot go on. */
interface Problem {
  text: string;
  failure: Failure;
  /** A pull request that an error left without a decision. */
  undecided?: FixPull;
}

/** The checks of pull request `number` that count, by `requiredChecks`. */
async function readRelevantChecks(deps: PipelineDeps, number: number): Promise<PullRequestChecks> {
  const checks = await retryRemote(deps, () => deps.pulls.readChecks(number));
  return relevantChecks(checks, deps.config.requiredChecks);
}

/** Why the checks of `head` cannot pass although they finished: every one was skipped. */
const NO_RUN_REASON = "CI ran no check: every check was skipped";

/**
 * Why waiting for the checks of `head` ended; names the required checks that GitHub did not show last.
 * `relevant` is what counted last; when every check was skipped, that is the reason.
 */
function ciTimeout(deps: PipelineDeps, head: string, last: PullRequestChecks | undefined, relevant: PullRequestChecks | undefined): StepFailure {
  if (relevant?.state === "no-run") return new StepFailure(NO_RUN_REASON, { cause: "commit", retry: false });
  const missing = missingChecks(last ?? { headSha: head, state: "none", checks: [] }, deps.config.requiredChecks);
  const why = missing.length === 0 ? "" : `; GitHub does not show the required checks ${missing.join(", ")}`;
  return new StepFailure(`CI did not finish on ${shortSha(head)} within ${inMinutes(ciWaitMs(deps))}${why}`, { cause: "machine", retry: false });
}

/**
 * Waits until the checks on this commit that count have finished, and returns whether all passed.
 * Throws when they take too long, and when, at the end of that wait, every check was skipped: a check
 * that did not run is waited for like a missing one, and never merges. `evidence` gets the checks that
 * were read last, also then.
 */
async function isCiGreen(deps: PipelineDeps, number: number, head: string, evidence: PullEvidence): Promise<boolean> {
  const deadline = deps.clock.now().getTime() + ciWaitMs(deps);
  let last: PullRequestChecks | undefined;
  let relevant: PullRequestChecks | undefined;
  for (;;) {
    const shown = await retryRemote(deps, () => deps.pulls.readChecks(number));
    const checks = relevantChecks(shown, deps.config.requiredChecks);
    // Just after a push, GitHub can still show the checks of nothing or of the commit before.
    if (checks.headSha === head) {
      last = shown;
      relevant = checks;
      evidence.checks = checks.checks.map(({ name, state }) => ({ name, state }));
      if (checks.state === "passed" || checks.state === "failed") return checks.state === "passed";
    }
    if (deps.clock.now().getTime() >= deadline) throw ciTimeout(deps, head, last, relevant);
    await deps.clock.sleep(POLL_MS);
  }
}

/** Fills `evidence` on the way, so that it is kept when a later step throws. */
async function decide(context: StageContext, head: string, number: number, evidence: PullEvidence): Promise<MergeDecision> {
  const { deps } = context;
  const { base } = resultOf(context, "intake");
  // From git, not from what the Fixer recorded: this is the check that keeps sources from merging.
  const paths = touchedPaths(await diffFiles(deps.git, base, head));
  let ciGreen = await isCiGreen(deps, number, head, evidence);
  let gatePassed = false;
  if (ciGreen) {
    const target = { pullRequest: number };
    await deps.sonar.waitForAnalysis(target, head, ciWaitMs(deps));
    evidence.gate = await deps.sonar.qualityGate(target);
    gatePassed = evidence.gate.status === "passed";
    // Checks that started late were not there the first time.
    ciGreen = await isCiGreen(deps, number, head, evidence);
  }
  return decideMerge(deps.config.merge, paths, detectAdapter(deps, deps.git.dir), ciGreen, gatePassed);
}

/** Merges `head` when the decision says so. */
async function apply(
  context: StageContext,
  common: Pick<PullOutcome, "source" | "number" | "url" | "repair">,
  decision: MergeDecision,
  head: string,
  evidence: PullEvidence,
): Promise<PullOutcome> {
  const { deps, sha } = context;
  if (decision.action !== "merge") return { ...common, ...decision, ...evidence };
  const step = `${sha}:${common.source}` as const;
  const { mergeCommit } = await retryRemote(deps, () => deps.pulls.squashMerge(step, common.number, head));
  return { ...common, ...decision, mergeCommit, ...evidence };
}

/** What went wrong before the repair, and what went wrong with it. */
function parkAfterRepair(common: Pick<PullOutcome, "source" | "number" | "url">, first: string, problem: string, evidence: PullEvidence): PullOutcome {
  const repair = `one repair was tried: ${problem}`;
  return { ...common, action: "park", reason: `${first} (${repair})`, repair, ...evidence };
}

/** Pushes the repaired head and decides on it. Never repairs again. */
async function afterRepair(
  context: StageContext,
  fix: ReadyFix,
  pull: PullRequestRef,
  repair: RepairResult,
  evidence: PullEvidence,
): Promise<PullOutcome> {
  const common = { source: fix.source, number: pull.number, url: pull.url };
  if (repair.state === "refused") return parkAfterRepair(common, repair.first, repair.reason, evidence);
  await pushFix(context, { source: fix.source, branch: fix.branch, head: repair.head }, "push-repair");
  context.deps.log(`${pull.url}: repair pushed`);
  // From now on, only the new head counts.
  delete evidence.checks;
  delete evidence.gate;
  const decision = await decide(context, repair.head, pull.number, evidence);
  if (decision.action === "park") return parkAfterRepair(common, repair.first, decision.reason, evidence);
  return apply(context, { ...common, repair: `repaired once after: ${repair.first}` }, decision, repair.head, evidence);
}

/** What failed on the first head, when a repair may be tried. */
async function failureToRepair(
  context: StageContext,
  fix: ReadyFix,
  number: number,
  evidence: PullEvidence,
  used: CommitBudget,
): Promise<GateFailure | undefined> {
  const { deps } = context;
  if (!deps.config.repair || !isRed(evidence) || !hasRepairBudget(deps, used)) return undefined;
  // Again, for the links to the jobs. Only the checks that count, so a foreign one never starts a repair.
  const { headSha, checks } = await readRelevantChecks(deps, number);
  if (headSha !== fix.head) return undefined;
  return collectFailure(deps, number, fix.head, checks);
}

async function handlePull(
  context: StageContext,
  fix: PushedFix,
  pull: PullRequestRef,
  evidence: PullEvidence,
  used: CommitBudget,
): Promise<PullOutcome> {
  const common = { source: fix.source, number: pull.number, url: pull.url };
  if (fix.state === "suspected-bug") {
    const tests = fix.failures.map(({ file, name }) => `${file}: ${name}`).join(", ");
    const kind = fix.source === "fuzzer" ? "property tests" : "new tests";
    return { ...common, action: "park", reason: `suspected bug, ${kind} fail on the current code: ${tests}` };
  }
  // First: after a repair, GitHub shows its head, and waiting for the checks of the old one would use up the whole wait.
  const recorded = recordedRepair(context, fix.source);
  if (recorded !== undefined && isRepairOf(context, fix)) return afterRepair(context, fix, pull, recorded, evidence);
  const decision = await decide(context, fix.head, pull.number, evidence);
  // A repair of the fix before a retry used the one repair of the commit.
  if (decision.action === "park" && recorded === undefined) {
    const failure = await failureToRepair(context, fix, pull.number, evidence, used);
    if (failure !== undefined) {
      const repair = await repairFix({ context, fix, number: pull.number, first: decision.reason, failure, used });
      context.deps.log(`${pull.url}: repair ${repair.state}`);
      return afterRepair(context, fix, pull, repair, evidence);
    }
  }
  return apply(context, common, decision, fix.head, evidence);
}

async function openPull(context: StageContext, fix: PushedFix): Promise<PullRequestRef> {
  const { deps, sha } = context;
  await pushFix(context, fix);
  const text = pullText(fix, sha, resultOf(context, "intake"), resultOf(context, "analyst").brief);
  const pull = { branch: fix.branch, base: deps.config.mainBranch, ...text };
  // One per branch: after a retry, the push gave the pull request its new head.
  const ref = await retryRemote(deps, () => deps.pulls.create(`${sha}:${fix.source}`, pull));
  await labelPull(context, { source: fix.source, number: ref.number });
  if (isRetriedFix(context, fix)) await commentRetried(context, fix, ref);
  return ref;
}

/** Returns the problem when the fix cannot go on. A problem with one fix does not stop the other. */
async function handleFix(context: StageContext, fix: Fix, pulls: PullOutcome[], used: CommitBudget): Promise<Problem | undefined> {
  if (fix.state === "none") return undefined;
  // This stage cannot make the fix again, so another try does not help.
  if (fix.state === "parked") return { text: fix.reason, failure: { cause: fix.cause ?? "commit", retry: false } };
  const evidence: PullEvidence = {};
  let pull: PullRequestRef | undefined;
  try {
    pull = await openPull(context, fix);
    const outcome = await handlePull(context, fix, pull, evidence, used);
    pulls.push(outcome);
    context.deps.log(`${outcome.url}: ${outcome.action} (${outcome.reason})`);
    if (outcome.action !== "merge") await askReviewers(context, outcome);
    if (outcome.action !== "park") return undefined;
    return { text: `${pull.url}: ${outcome.reason}`, failure: { cause: "commit", retry: false } };
  } catch (error) {
    const reason = describeError(error);
    const failure = classifyFailure(error);
    if (pull === undefined) return { text: `${fix.branch}: ${reason}`, failure };
    const { number, url } = pull;
    pulls.push({ source: fix.source, number, url, action: "park", reason, ...evidence });
    return { text: `${url}: ${reason}`, failure, undecided: { source: fix.source, number } };
  }
}

/**
 * One problem of the commit is enough to make the whole failure the commit's: trying again cannot
 * solve it. `result` has every pull request, also one that was merged.
 */
function combine(problems: readonly Problem[], result: GatekeeperResult): StepFailure {
  const isMachine = problems.every(({ failure }) => failure.cause === "machine");
  const failure: Failure = {
    cause: isMachine ? "machine" : "commit",
    retry: isMachine && problems.every((problem) => problem.failure.retry),
  };
  // Plain data; the ledger stores it as JSON.
  return new StepFailure(problems.map(({ text }) => text).join("; "), failure, { result: result as unknown as JsonValue });
}

/** The stage failed. Unless it is tried again, which can still merge them, its undecided pull requests wait for a person. */
async function failStage(context: StageContext, problems: readonly Problem[], pulls: PullOutcome[]): Promise<never> {
  const failure = combine(problems, { pulls });
  if (!failure.failure.retry) {
    for (const { undecided } of problems) if (undecided !== undefined) await askReviewers(context, undecided);
  }
  throw failure;
}

/**
 * Opens a pull request per fix, waits for CI and the quality gate, and applies the merge policy. A red
 * pull request of a `ready` fix gets one repair by Tirion.
 */
export async function gatekeeperStage(context: StageContext): Promise<GatekeeperResult> {
  const pulls: PullOutcome[] = [];
  const problems: Problem[] = [];
  const { fixes, used: fixerUsed } = resultOf(context, "fixer");
  // A repair counts on from the Fixer, a second one from the first.
  let used = fixerUsed;
  for (const fix of fixes) {
    const problem = await handleFix(context, fix, pulls, used);
    if (problem !== undefined) problems.push(problem);
    used = recordedRepair(context, fix.source)?.used ?? used;
  }
  if (problems.length > 0) return failStage(context, problems, pulls);
  return { pulls };
}
