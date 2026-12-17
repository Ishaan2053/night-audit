import { diffFiles, touchedPaths } from "../git/diff.ts";
import type { PullRequestChecks, PullRequestRef } from "../git/github.ts";
import { pushCommit, runRemote } from "../git/remote.ts";
import { CI_TIMEOUT_MS } from "./analyst.ts";
import { detectAdapter } from "./checkout.ts";
import { classifyFailure, describeError, StepFailure, type Failure } from "./failure.ts";
import { decideMerge, type MergeDecision } from "./guardrails.ts";
import { pullText, type PushedFix } from "./pull-text.ts";
import { retryRemote } from "./remote-retry.ts";
import {
  resultOf,
  shortSha,
  type Fix,
  type GatekeeperResult,
  type PipelineDeps,
  type PullOutcome,
  type StageContext,
} from "./types.ts";

const POLL_MS = 20_000;
const REMOTE = "origin";

/** Why a fix cannot go on. */
interface Problem {
  text: string;
  failure: Failure;
}

/** Effect `<sha>:<source>:push`. */
async function pushFix({ deps, sha }: StageContext, { source, branch, head }: PushedFix): Promise<void> {
  const { git, ledger } = deps;
  await retryRemote(deps, () =>
    ledger.once(
      `${sha}:${source}:push`,
      async () => {
        await pushCommit(git, head, REMOTE, branch);
        return { head };
      },
      async () => {
        const listed = await runRemote(git, ["ls-remote", REMOTE, `refs/heads/${branch}`]);
        return listed.startsWith(head) ? { happened: true, result: { head } } : { happened: false };
      },
    ),
  );
}

/** Waits until the checks on this commit have finished. Throws when they take too long. */
async function waitForChecks(deps: PipelineDeps, number: number, head: string): Promise<PullRequestChecks> {
  const deadline = deps.clock.now().getTime() + CI_TIMEOUT_MS;
  for (;;) {
    const checks = await retryRemote(deps, () => deps.pulls.readChecks(number));
    // Just after a push, GitHub can still show the checks of nothing or of the commit before.
    const finished = checks.headSha === head && (checks.state === "passed" || checks.state === "failed");
    if (finished) return checks;
    if (deps.clock.now().getTime() >= deadline) {
      const minutes = String(CI_TIMEOUT_MS / 60_000);
      throw new StepFailure(`CI did not finish on ${shortSha(head)} within ${minutes} minutes`, { cause: "machine", retry: false });
    }
    await deps.clock.sleep(POLL_MS);
  }
}

async function isCiGreen(deps: PipelineDeps, number: number, head: string): Promise<boolean> {
  return (await waitForChecks(deps, number, head)).state === "passed";
}

async function decide(context: StageContext, fix: PushedFix, number: number): Promise<MergeDecision> {
  const { deps } = context;
  const { base } = resultOf(context, "intake");
  // From git, not from what the Fixer recorded: this is the check that keeps sources from merging.
  const paths = touchedPaths(await diffFiles(deps.git, base, fix.head));
  let ciGreen = await isCiGreen(deps, number, fix.head);
  let gatePassed = false;
  if (ciGreen) {
    const target = { pullRequest: number };
    await deps.sonar.waitForAnalysis(target, fix.head, CI_TIMEOUT_MS);
    gatePassed = (await deps.sonar.qualityGate(target)).status === "passed";
    // Checks that started late were not there the first time.
    ciGreen = await isCiGreen(deps, number, fix.head);
  }
  return decideMerge(deps.config.merge, paths, detectAdapter(deps, deps.git.dir), ciGreen, gatePassed);
}

async function handlePull(context: StageContext, fix: PushedFix, pull: PullRequestRef): Promise<PullOutcome> {
  const { deps, sha } = context;
  const common = { source: fix.source, number: pull.number, url: pull.url };
  if (fix.state === "suspected-bug") {
    const tests = fix.failures.map(({ file, name }) => `${file}: ${name}`).join(", ");
    return { ...common, action: "park", reason: `suspected bug, new tests fail on the current code: ${tests}` };
  }
  const decision = await decide(context, fix, pull.number);
  if (decision.action !== "merge") return { ...common, ...decision };
  const step = `${sha}:${fix.source}` as const;
  const { mergeCommit } = await retryRemote(deps, () => deps.pulls.squashMerge(step, pull.number, fix.head));
  return { ...common, ...decision, mergeCommit };
}

async function openPull(context: StageContext, fix: PushedFix): Promise<PullRequestRef> {
  const { deps, sha } = context;
  await pushFix(context, fix);
  const text = pullText(fix, sha, resultOf(context, "intake"));
  const pull = { branch: fix.branch, base: deps.config.mainBranch, ...text };
  return retryRemote(deps, () => deps.pulls.create(`${sha}:${fix.source}`, pull));
}

/** Returns the problem when the fix cannot go on. A problem with one fix does not stop the other. */
async function handleFix(context: StageContext, fix: Fix, pulls: PullOutcome[]): Promise<Problem | undefined> {
  if (fix.state === "none") return undefined;
  // This stage cannot make the fix again, so another try does not help.
  if (fix.state === "parked") return { text: fix.reason, failure: { cause: fix.cause ?? "commit", retry: false } };
  let place = fix.branch;
  try {
    const pull = await openPull(context, fix);
    place = pull.url;
    const outcome = await handlePull(context, fix, pull);
    pulls.push(outcome);
    context.deps.log(`${outcome.url}: ${outcome.action} (${outcome.reason})`);
    if (outcome.action !== "park") return undefined;
    return { text: `${place}: ${outcome.reason}`, failure: { cause: "commit", retry: false } };
  } catch (error) {
    return { text: `${place}: ${describeError(error)}`, failure: classifyFailure(error) };
  }
}

/** One problem of the commit is enough to make the whole failure the commit's: trying again cannot solve it. */
function combine(problems: readonly Problem[]): StepFailure {
  const isMachine = problems.every(({ failure }) => failure.cause === "machine");
  return new StepFailure(problems.map(({ text }) => text).join("; "), {
    cause: isMachine ? "machine" : "commit",
    retry: isMachine && problems.every(({ failure }) => failure.retry),
  });
}

/** Opens a pull request per fix, waits for CI and the quality gate, and applies the merge policy. */
export async function gatekeeperStage(context: StageContext): Promise<GatekeeperResult> {
  const pulls: PullOutcome[] = [];
  const problems: Problem[] = [];
  for (const fix of resultOf(context, "fixer").fixes) {
    const problem = await handleFix(context, fix, pulls);
    if (problem !== undefined) problems.push(problem);
  }
  if (problems.length > 0) throw combine(problems);
  return { pulls };
}
