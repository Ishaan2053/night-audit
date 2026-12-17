import { branchFor, inCheckout, sourceFiles } from "./checkout.ts";
import { accountKills, commitBudget, NOTHING_USED } from "./guardrails.ts";
import { Meter } from "./meter.ts";
import { resultOf, type MutatorResult, type StageContext } from "./types.ts";

const NOTHING_TO_MUTATE: MutatorResult = {
  baseline: { flaky: [], failing: [] },
  counts: { killed: 0, survived: 0, flakyKills: 0, errors: 0, unattributed: 0 },
  survivors: [],
  skipped: [],
  used: NOTHING_USED,
};

/** Looks for unstable tests, then mutates the lines of the commit. */
export async function mutatorStage(context: StageContext): Promise<MutatorResult> {
  const { config, clock } = context.deps;
  const { base, files } = resultOf(context, "intake");
  if (files.length === 0) return NOTHING_TO_MUTATE;
  return inCheckout(context, branchFor(context.sha, "audit"), base, async (_worktree, adapter) => {
    const sources = sourceFiles(files, adapter);
    // Tests are still needed to check a fix for a SonarQube issue.
    if (sources.length === 0 && resultOf(context, "analyst").issues.length === 0) return NOTHING_TO_MUTATE;
    const meter = new Meter(commitBudget(config.budgets), NOTHING_USED, clock);
    const baseline = await meter.time(async () => {
      await adapter.install();
      return adapter.baselineFlaky();
    });
    if (meter.exhausted(["minutes"]).length > 0) throw new Error("the time budget was used up before the mutation run");
    const limits = { mutants: meter.remaining.mutants, timeoutMs: meter.remainingMs };
    const result = await meter.time(() => adapter.mutate(sources, limits));
    if (result.status === "unsupported") throw new Error(`mutation testing is not possible: ${result.reason}`);
    meter.spend({ mutants: result.mutants.length });
    const account = accountKills(result.mutants, baseline.flaky);
    const total = result.mutants.length;
    if (total > 0 && account.errors.length === total) {
      context.deps.log(`warning: the mutation tool could not test any of the ${String(total)} mutants`);
    }
    return {
      baseline,
      counts: {
        killed: account.killed.length,
        survived: account.survived.length,
        flakyKills: account.flakyKills.length,
        errors: account.errors.length,
        unattributed: account.unattributed.length,
      },
      survivors: account.survived,
      skipped: result.skipped,
      used: meter.used,
    };
  });
}
