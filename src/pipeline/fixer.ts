import type { RepoAdapter } from "../adapters/types.ts";
import type { Git } from "../git/command.ts";
import { branchFor, inCheckout } from "./checkout.ts";
import { FixCheckout } from "./fix-checkout.ts";
import { fixIssues } from "./fix-issues.ts";
import { classifyFailure, describeError, StepLeftOpen } from "./failure.ts";
import { commitBudget } from "./guardrails.ts";
import { killMutants } from "./kill-mutants.ts";
import { Meter } from "./meter.ts";
import {
  lastFixerResult,
  resultOf,
  type Fix,
  type FixerResult,
  type FixOutcome,
  type FixSource,
  type StageContext,
} from "./types.ts";

export interface FixJob {
  context: StageContext;
  checkout: FixCheckout;
  branch: string;
  base: string;
  /** Shared by both fixes of the commit. */
  meter: Meter;
  /** The Tirion sessions of this fix only. */
  sessions: string[];
}

/** A fix that is finished is worth recording, also when the other one fails. That one is not tried again. */
async function keepingFinished(other: Fix | undefined, work: () => Promise<FixOutcome>): Promise<FixOutcome> {
  try {
    return await work();
  } catch (error) {
    const isFinished = other?.state === "ready" || other?.state === "suspected-bug";
    if (!isFinished || error instanceof StepLeftOpen) throw error;
    return { state: "parked", reason: describeError(error), cause: classifyFailure(error).cause };
  }
}

/**
 * Lets Tirion repair what the Analyst and the Mutator found. Each has its own branch, so that
 * new tests can be merged on their own when the policy does not allow source changes.
 *
 * After a retry of the commit, only a fix that was parked is made again. The other one may have been
 * pushed already, and a branch is pushed only once: the Gatekeeper would wait for a new head in vain.
 */
export async function fixerStage(context: StageContext): Promise<FixerResult> {
  const { config, clock } = context.deps;
  const { base } = resultOf(context, "intake");
  const { survivors, used } = resultOf(context, "mutator");
  const meter = new Meter(commitBudget(config.budgets), used, clock);

  type Work = (job: FixJob) => Promise<FixOutcome>;
  const attempt = async (source: FixSource, found: number, sessions: string[], work: Work): Promise<FixOutcome> => {
    if (found === 0) return { state: "none", reason: "nothing to fix" };
    const exhausted = meter.exhausted(["minutes", "tirionRuns"]);
    if (exhausted.length > 0) return { state: "parked", reason: `budget used up: ${exhausted.join(", ")}` };
    const branch = branchFor(context.sha, source);
    return inCheckout(context, branch, base, async (worktree: Git, adapter: RepoAdapter) => {
      const checkout = await meter.time(() => FixCheckout.prepare(worktree, adapter, base));
      return work({ context, checkout, branch, base, meter, sessions });
    });
  };
  const fix = async (source: FixSource, found: number, other: Fix | undefined, work: Work): Promise<Fix> => {
    const sessions: string[] = [];
    const outcome = await keepingFinished(other, () => attempt(source, found, sessions, work));
    return { source, ...outcome, ...(sessions.length > 0 && { sessions }) };
  };

  const earlier = lastFixerResult(context.deps.ledger, context.sha)?.fixes ?? [];
  const reusable = (source: FixSource): Fix | undefined =>
    earlier.find((candidate) => candidate.source === source && candidate.state !== "parked");
  const earlierIssues = reusable("analyst");

  // The tests come first: they are what can be merged without a person.
  const tests = reusable("mutator") ?? (await fix("mutator", survivors.length, earlierIssues, killMutants));
  const found = resultOf(context, "analyst").issues.length;
  const issues = earlierIssues ?? (await fix("analyst", found, tests, fixIssues));
  return { fixes: [tests, issues], used: meter.used };
}
