import type { Mutant } from "../adapters/types.ts";
import type { AgentUse } from "../agents/run-agent.ts";
import { MAX_REVIEW_REASON_LENGTH, type Review, type Reviewer } from "../review/reviewer.ts";
import { reviewPrompt } from "../tirion/prompts.ts";
import { askTirion } from "./ask-tirion.ts";
import { describeError } from "./failure.ts";
import { checkReadyFix, type ReadyFix } from "./fix-checks.ts";
import type { FixJob } from "./fixer.ts";
import { mutantKey } from "./guardrails.ts";
import { originalJob } from "./repair.ts";
import { resultOf, shortSha } from "./types.ts";

const NAME = "reviewer";
const MAX_ANSWER_LENGTH = 300;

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

async function reviewed(job: FixJob, fix: ReadyFix, reviewer: Reviewer, uses: AgentUse[]): Promise<Review> {
  const review = await askReviewer(job, fix, reviewer);
  uses.push(review.use);
  job.context.deps.log(`fixer: the second agent on the ${fix.source} fix: ${review.state}: ${review.reason.replaceAll(/\s+/g, " ")}`);
  return review;
}

type Round = { ok: true; fix: ReadyFix } | { ok: false; reason: string };

/** The mutants that the new head kills, counted from all survivors of the Mutator. */
function withSurvivors(job: FixJob, fix: ReadyFix, survivors: readonly Mutant[]): Pick<ReadyFix, "killed" | "unkilled"> {
  if (fix.source === "analyst") return { killed: fix.killed, unkilled: fix.unkilled };
  const alive = new Set(survivors.map(mutantKey));
  const killed = resultOf(job.context, "mutator").survivors.filter((mutant) => !alive.has(mutantKey(mutant)));
  return { killed, unkilled: [...survivors] };
}

/** Tirion's answer to the objection, checked like the fix was. `sessions` gets the session only when it is used. */
async function secondRound(job: FixJob, fix: ReadyFix, objection: string): Promise<Round> {
  const { context, checkout } = job;
  const { deps, sha } = context;
  const original = originalJob(context, fix, checkout.adapter);
  const prompt = reviewPrompt({ original, objection, mustNeverBreak: deps.config.scope.mustNeverBreak });
  const sessions = [...job.sessions];
  const name = `${shortSha(sha)}-${fix.source}-review`;
  const run = await askTirion(deps, job.meter, { name, cwd: checkout.worktree.dir, prompt, sessions, resumeSessionId: job.sessions.at(-1) });
  if (run.status === "parked") return { ok: false, reason: `Tirion stopped (${run.reason}): ${run.detail}` };
  const head = await checkout.commit(`${fix.source === "mutator" ? "test" : "fix"}: answer the review of ${shortSha(sha)}\n\nWritten by Tirion for Night Audit.`);
  if (head === fix.head) {
    const answer = run.finalText.trim().slice(0, MAX_ANSWER_LENGTH);
    return { ok: false, reason: answer === "" ? "Tirion changed nothing" : `Tirion changed nothing: ${answer}` };
  }
  const check = await checkReadyFix(job, fix, head);
  if (!check.ok) return check;
  job.sessions.splice(0, job.sessions.length, ...sessions);
  Object.assign(job.accepted, { prompt, finalText: run.finalText });
  return { ok: true, fix: { ...fix, head, ...withSurvivors(job, fix, check.survivors) } };
}

/** Any failure keeps the first version: it passed every check. The worktree goes back to it. */
async function sendBack(job: FixJob, fix: ReadyFix, objection: string): Promise<Round> {
  const exhausted = job.meter.exhausted(["minutes", "tirionRuns"]);
  if (exhausted.length > 0) return { ok: false, reason: `budget used up: ${exhausted.join(", ")}` };
  let round: Round;
  try {
    round = await secondRound(job, fix, objection);
  } catch (error) {
    round = { ok: false, reason: describeError(error) };
  }
  if (!round.ok) await job.checkout.reset(fix.head);
  return round;
}

/**
 * Has a second agent read a `ready` fix, with the worktree still open. It only advises: neither the
 * merge nor any check depends on what it says, and without minutes or after an error the fix goes on
 * as `unavailable`. There is no ledger key: after a kill, the Fixer runs and asks again.
 *
 * An objection sends the fix back to Tirion once, in the session of the fix. A new version that passes
 * the checks of the fix is reviewed once more, and that review is final. Otherwise the first version
 * stays, with its objection.
 */
export async function reviewFix(job: FixJob, fix: ReadyFix, uses: AgentUse[]): Promise<ReadyFix> {
  const { reviewer, log } = job.context.deps;
  if (reviewer === undefined) return fix;
  const review = await reviewed(job, fix, reviewer, uses);
  if (review.state !== "objected") return { ...fix, review };
  const round = await sendBack(job, fix, review.reason);
  if (!round.ok) {
    log(`fixer: the ${fix.source} fix was sent back once and stays as it was: ${round.reason.replaceAll(/\s+/g, " ")}`);
    return { ...fix, review };
  }
  const second = await reviewed(job, round.fix, reviewer, uses);
  return { ...round.fix, review: { ...second, rounds: 2 } };
}
