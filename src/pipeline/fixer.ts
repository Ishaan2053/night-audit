import type { RepoAdapter } from "../adapters/types.ts";
import type { Git } from "../git/command.ts";
import { branchFor, inCheckout } from "./checkout.ts";
import { FixCheckout } from "./fix-checkout.ts";
import { fixIssues } from "./fix-issues.ts";
import { commitBudget } from "./guardrails.ts";
import { killMutants } from "./kill-mutants.ts";
import { Meter } from "./meter.ts";
import { resultOf, type Fix, type FixerResult, type FixOutcome, type FixSource, type StageContext } from "./types.ts";

export interface FixJob {
  context: StageContext;
  checkout: FixCheckout;
  branch: string;
  base: string;
  meter: Meter;
}

/**
 * Lets Tirion repair what the Analyst and the Mutator found. Each has its own branch, so that
 * new tests can be merged on their own when the policy does not allow source changes.
 */
export async function fixerStage(context: StageContext): Promise<FixerResult> {
  const { config, clock } = context.deps;
  const { base } = resultOf(context, "intake");
  const { survivors, used } = resultOf(context, "mutator");
  const meter = new Meter(commitBudget(config.budgets), used, clock);

  const fix = async (source: FixSource, found: number, work: (job: FixJob) => Promise<FixOutcome>): Promise<Fix> => {
    if (found === 0) return { source, state: "none", reason: "nothing to fix" };
    const exhausted = meter.exhausted(["minutes", "tirionRuns"]);
    if (exhausted.length > 0) return { source, state: "parked", reason: `budget used up: ${exhausted.join(", ")}` };
    const branch = branchFor(context.sha, source);
    const outcome = await inCheckout(context, branch, base, async (worktree: Git, adapter: RepoAdapter) => {
      const checkout = await meter.time(() => FixCheckout.prepare(worktree, adapter, base));
      return work({ context, checkout, branch, base, meter });
    });
    return { source, ...outcome };
  };

  // The tests come first: they are what can be merged without a person.
  const tests = await fix("mutator", survivors.length, killMutants);
  const issues = await fix("analyst", resultOf(context, "analyst").issues.length, fixIssues);
  return { fixes: [tests, issues], used: meter.used };
}
