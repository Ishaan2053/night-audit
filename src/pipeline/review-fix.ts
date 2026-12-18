import type { AgentUse } from "../agents/run-agent.ts";
import { MAX_REVIEW_REASON_LENGTH, type Review, type Reviewer } from "../review/reviewer.ts";
import { describeError } from "./failure.ts";
import type { ReadyFix } from "./fix-checks.ts";
import type { FixJob } from "./fixer.ts";

const NAME = "reviewer";

function unavailable(reason: string): Review {
  const use: AgentUse = { name: NAME, source: "rules", calls: 0, tokens: 0, reason };
  return { state: "unavailable", reason: reason.slice(0, MAX_REVIEW_REASON_LENGTH), rounds: 0, use };
}

function listed(items: readonly string[]): string {
  return items.length === 0 ? "none" : items.map((item) => JSON.stringify(item)).join(", ");
}

/** Written by Night Audit from its own checks, not by Tirion. */
export function reviewFacts(fix: ReadyFix, paths: readonly string[]): string {
  const killed = fix.killed.map(({ file, line, mutator }) => `${file}:${String(line)} ${mutator}`);
  const issues = fix.issues.map(({ path, rule }) => `${path} ${rule}`);
  return [
    "Facts checked by Night Audit's own code, not written by Tirion:",
    `- Paths changed from the base: ${listed(paths)}`,
    "- The test suite passed after the change.",
    "- No test that passed before is gone or skipped; existing tests were only added to.",
    `- Mutants that the new tests kill: ${listed(killed)}`,
    `- Mutants that still survive: ${String(fix.unkilled.length)}`,
    `- SonarQube issues the change was asked to fix: ${listed(issues)}`,
  ].join("\n");
}

async function askReviewer(job: FixJob, fix: ReadyFix, reviewer: Reviewer): Promise<Review> {
  const { context, checkout, base, meter, accepted } = job;
  if (meter.remainingMs <= 0) return unavailable("no minutes are left in the commit's budget");
  try {
    return await meter.time(async () => {
      const diff = await checkout.worktree.run(["diff", base, fix.head]);
      const evidence = reviewFacts(fix, await checkout.paths(fix.head));
      const input = { commit: context.sha, task: accepted.prompt, claim: accepted.finalText, diff, evidence };
      return reviewer.review({ ...input, timeoutMs: meter.remainingMs });
    });
  } catch (error) {
    return unavailable(describeError(error));
  }
}

/**
 * Has a second agent read a `ready` fix, with the worktree still open. It only advises: neither the
 * merge nor any check depends on what it says, and without minutes or after an error the fix goes on
 * as `unavailable`. There is no ledger key: after a kill, the Fixer runs and asks again.
 */
export async function reviewFix(job: FixJob, fix: ReadyFix, uses: AgentUse[]): Promise<ReadyFix> {
  const { reviewer, log } = job.context.deps;
  if (reviewer === undefined) return fix;
  const review = await askReviewer(job, fix, reviewer);
  uses.push(review.use);
  log(`fixer: the second agent on the ${fix.source} fix: ${review.state}: ${review.reason.replaceAll(/\s+/g, " ")}`);
  return { ...fix, review };
}
