import { fixIssuesPrompt } from "../tirion/prompts.ts";
import { askTirion } from "./ask-tirion.ts";
import { classifyTirion, StepFailure } from "./failure.ts";
import type { FixJob } from "./fixer.ts";
import { classifyNewTestFailure } from "./guardrails.ts";
import { describeTestProblems } from "./test-rules.ts";
import { resultOf, shortSha, type FixOutcome } from "./types.ts";

/** Has Tirion fix the SonarQube issues once, on the lines of the commit only. */
export async function fixIssues({ context, checkout, branch, base, meter, sessions }: FixJob): Promise<FixOutcome> {
  const { files } = resultOf(context, "intake");
  const { issues, brief } = resultOf(context, "analyst");
  const { baseline } = resultOf(context, "mutator");
  if (files.every(({ ranges }) => ranges.length === 0)) {
    return { state: "none", reason: "the commit has no lines left that may be changed" };
  }
  const run = await askTirion(context.deps, meter, {
    name: `${shortSha(context.sha)}-analyst`,
    cwd: checkout.worktree.dir,
    prompt: fixIssuesPrompt({ issues, files, mustNeverBreak: context.deps.config.scope.mustNeverBreak, brief }),
    sessions,
  });
  if (run.status === "parked") {
    const reason = `Tirion stopped (${run.reason}): ${run.detail}`;
    const failure = classifyTirion(run);
    if (failure !== undefined) throw new StepFailure(reason, failure);
    return { state: "parked", reason };
  }

  const message = `fix: SonarQube issues from ${shortSha(context.sha)}\n\nWritten by Tirion for Night Audit.`;
  const head = await checkout.commit(message);
  if (head === base) return { state: "none", reason: "Tirion found nothing that it could change" };
  const outside = await checkout.outsideOf(files, head);
  if (outside.length > 0) {
    return { state: "parked", reason: `Tirion changed more than the allowed lines: ${outside.join(", ")}` };
  }
  const changed = await checkout.changedTests(head);
  if (changed.length > 0) return { state: "parked", reason: describeTestProblems(changed) };
  const paths = await checkout.paths(head);
  const { failed, lost } = await meter.time(() => checkout.test(baseline));
  const broken = failed
    .filter((test) => !["flaky", "known-failure"].includes(classifyNewTestFailure(test, baseline, paths, checkout.adapter)))
    .map(({ file, name }) => `${file}: ${name}`);
  if (broken.length + lost.length > 0) {
    return { state: "parked", reason: `tests fail or are gone after the fix: ${[...broken, ...lost].join(", ")}` };
  }
  return { state: "ready", branch, head, killed: [], unkilled: [], issues, note: "" };
}
