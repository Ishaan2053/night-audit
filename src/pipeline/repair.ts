import type { RepoAdapter } from "../adapters/types.ts";
import type { Git } from "../git/command.ts";
import type { JsonValue } from "../ledger/entries.ts";
import { repairPrompt, type OriginalJob } from "../tirion/prompts.ts";
import { askTirion } from "./ask-tirion.ts";
import { branchFor, inCheckout } from "./checkout.ts";
import { classifyFailure, classifyTirion, describeError, StepFailure, StepLeftOpen } from "./failure.ts";
import { checkReadyFix, type ReadyFix } from "./fix-checks.ts";
import { FixCheckout } from "./fix-checkout.ts";
import type { FixJob } from "./fixer.ts";
import type { GateFailure } from "./gate-failure.ts";
import { commitBudget, type CommitBudget } from "./guardrails.ts";
import { Meter } from "./meter.ts";
import { resultOf, shortSha, type FixSource, type PipelineDeps, type PullEvidence, type StageContext } from "./types.ts";

const MAX_ANSWER_LENGTH = 300;

/**
 * The result of effect `<sha>:<source>:repair`. `first` is why the pull request could not be merged
 * before the repair. `used` is the budget of the commit after the repair, counted on from before it.
 */
export type RepairResult =
  | { state: "fixed"; head: string; first: string; used: CommitBudget }
  | { state: "refused"; reason: string; first: string; used: CommitBudget };

export interface RepairRequest {
  context: StageContext;
  fix: ReadyFix;
  /** Why the first head could not be merged. */
  first: string;
  failure: GateFailure;
  /** What the commit had used before the repair. */
  used: CommitBudget;
}

type Repaired = { ok: true; head: string } | { ok: false; reason: string };

/** Whether a check failed or the quality gate failed. Pending or missing checks and the gate `none` do not count. */
export function isRed({ checks = [], gate }: PullEvidence): boolean {
  return checks.some(({ state }) => state === "failed") || gate?.status === "failed";
}

/** Whether the commit has time and Tirion runs left after `used`. */
export function hasRepairBudget({ config, clock }: PipelineDeps, used: CommitBudget): boolean {
  return new Meter(commitBudget(config.budgets), used, clock).exhausted(["minutes", "tirionRuns"]).length === 0;
}

/** The recorded repair of a fix, if it finished. */
export function recordedRepair({ deps, sha }: StageContext, source: FixSource): RepairResult | undefined {
  const status = deps.ledger.effectStatus(`${sha}:${source}:repair`);
  // Only `repairFix` records this key.
  return status.state === "done" ? (status.result as unknown as RepairResult) : undefined;
}

/** The job of a `ready` fix as it was given, without the advice of agents. */
export function originalJob(context: StageContext, fix: ReadyFix, adapter: RepoAdapter): OriginalJob {
  if (fix.source === "analyst") return { kind: "issues", issues: fix.issues, files: resultOf(context, "intake").files };
  const { survivors } = resultOf(context, "mutator");
  const testFiles = [...new Set(survivors.map(({ file }) => adapter.testFileFor(file)))];
  return { kind: "mutants", mutants: survivors, testFiles };
}

async function repairIn(request: RepairRequest, meter: Meter, worktree: Git, adapter: RepoAdapter): Promise<Repaired> {
  const { context, fix, failure } = request;
  const { deps, sha } = context;
  const { base } = resultOf(context, "intake");
  // The original base, so that the checks compare with what the fix started from.
  const checkout = await meter.time(() => FixCheckout.prepare(worktree, adapter, base));
  const sessions = [...(fix.sessions ?? [])];
  const mustNeverBreak = deps.config.scope.mustNeverBreak;
  const run = await askTirion(deps, meter, {
    name: `${shortSha(sha)}-${fix.source}-repair`,
    cwd: worktree.dir,
    prompt: repairPrompt({ original: originalJob(context, fix, adapter), failure, mustNeverBreak }),
    sessions,
    resumeSessionId: fix.sessions?.at(-1),
  });
  if (run.status === "parked") {
    const reason = `Tirion stopped (${run.reason}): ${run.detail}`;
    const machine = classifyTirion(run);
    if (machine !== undefined) throw new StepFailure(reason, machine);
    return { ok: false, reason };
  }
  const head = await checkout.commit(`fix: repair the checks of ${shortSha(sha)}\n\nWritten by Tirion for Night Audit.`);
  if (head === fix.head) {
    const answer = run.finalText.trim().slice(0, MAX_ANSWER_LENGTH);
    return { ok: false, reason: answer === "" ? "Tirion changed nothing" : `Tirion changed nothing: ${answer}` };
  }
  // A repair is not reviewed, so the run that did it is not kept.
  const job: FixJob = { context, checkout, branch: fix.branch, base, meter, sessions, accepted: { prompt: "", finalText: "" } };
  const check = await checkReadyFix(job, fix, head);
  return check.ok ? { ok: true, head } : check;
}

/**
 * Machine problems are thrown, so that a retry of the commit can still repair. Anything else is the
 * answer of the repair.
 */
async function attemptRepair(request: RepairRequest): Promise<RepairResult> {
  const { context, fix, first, used } = request;
  const { config, clock } = context.deps;
  const meter = new Meter(commitBudget(config.budgets), used, clock);
  try {
    const branch = branchFor(context.sha, `${fix.source}-repair`);
    const repaired = await inCheckout(context, branch, fix.head, (worktree, adapter) => repairIn(request, meter, worktree, adapter));
    if (repaired.ok) return { state: "fixed", head: repaired.head, first, used: meter.used };
    return { state: "refused", reason: repaired.reason, first, used: meter.used };
  } catch (error) {
    if (error instanceof StepFailure || error instanceof StepLeftOpen) throw error;
    const failure = classifyFailure(error);
    if (failure.cause === "machine") throw new StepFailure(describeError(error), failure, { cause: error });
    return { state: "refused", reason: describeError(error), first, used: meter.used };
  }
}

/**
 * Effect `<sha>:<source>:repair`: Tirion gets one chance to repair a red pull request, in the session
 * that made the fix. The new head is checked like the fix was. A repair that was interrupted starts
 * again: its commit was never pushed.
 */
export async function repairFix(request: RepairRequest): Promise<RepairResult> {
  const { context, fix } = request;
  const result = await context.deps.ledger.once<JsonValue>(
    `${context.sha}:${fix.source}:repair`,
    // Plain data; the ledger stores it as JSON.
    async () => (await attemptRepair(request)) as unknown as JsonValue,
    () => ({ happened: false }),
  );
  return result as unknown as RepairResult;
}
