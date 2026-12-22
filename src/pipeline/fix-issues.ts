import { fixIssuesPrompt } from "../tirion/prompts.ts";
import { askTirion } from "./ask-tirion.ts";
import { checkIssueFix } from "./fix-checks.ts";
import type { FixJob } from "./fixer.ts";
import { commitWork, logAccepted } from "./tirion-work.ts";
import { resultOf, shortSha, type FixOutcome } from "./types.ts";

/** Has Tirion fix the SonarQube issues once, on the lines of the commit only. */
export async function fixIssues(job: FixJob): Promise<FixOutcome> {
  const { context, checkout, branch, base, meter, sessions } = job;
  const { files } = resultOf(context, "intake");
  const { issues, brief } = resultOf(context, "analyst");
  if (files.every(({ ranges }) => ranges.length === 0)) {
    return { state: "none", reason: "the commit has no lines left that may be changed" };
  }
  const prompt = fixIssuesPrompt({ issues, files, mustNeverBreak: context.deps.config.scope.mustNeverBreak, brief });
  const run = await askTirion(context.deps, meter, { name: `${shortSha(context.sha)}-analyst`, cwd: checkout.worktree.dir, prompt, sessions });
  const message = `fix: SonarQube issues from ${shortSha(context.sha)}\n\nWritten by Tirion for Night Audit.`;
  const work = await commitWork(checkout, run, base, message);
  if (work.state === "stopped") return { state: "parked", reason: work.reason };
  if (work.state === "unchanged") return { state: "none", reason: "Tirion found nothing that it could change" };
  const { head } = work;
  const check = await checkIssueFix(job, head);
  if (!check.ok) return { state: "parked", reason: check.reason };
  logAccepted(context.deps.log, "fixer: the analyst fix", work.unverified);
  Object.assign(job.accepted, { prompt, finalText: run.finalText });
  return { state: "ready", branch, head, killed: [], unkilled: [], issues, note: "" };
}
