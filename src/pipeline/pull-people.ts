import { createRedactor } from "../report/redact.ts";
import { withRetry } from "../retry.ts";
import { describeError } from "./failure.ts";
import { isTemporary } from "./remote-retry.ts";
import type { FixSource, PipelineDeps, StageContext } from "./types.ts";

/** The pull request of one fix. */
export interface FixPull {
  source: FixSource;
  number: number;
}

/** `PullRequests` puts the errors of all names into one. */
function isAnyTemporary(error: unknown): boolean {
  return error instanceof AggregateError ? error.errors.some(isTemporary) : isTemporary(error);
}

/** Never throws: a failure is one line in the log that names the setting. It decides nothing about the pull request. */
async function tryQuietly(deps: PipelineDeps, setting: string, number: number, work: () => Promise<void>): Promise<void> {
  const redact = deps.redact ?? createRedactor();
  const log = (line: string): void => {
    deps.log(redact(line).replaceAll(/\s+/g, " "));
  };
  try {
    await withRetry(work, { clock: deps.clock, log, isTemporary: isAnyTemporary });
  } catch (error) {
    log(`could not apply pullRequests.${setting} to pull request #${String(number)}: ${describeError(error)}`);
  }
}

/** Effect `<sha>:<source>:labels`: adds `pullRequests.labels`. */
export async function labelPull({ deps, sha }: StageContext, { source, number }: FixPull): Promise<void> {
  const { labels } = deps.config.pullRequests;
  await tryQuietly(deps, "labels", number, () => deps.pulls.addLabels(`${sha}:${source}`, number, labels));
}

/** Effect `<sha>:<source>:reviewers`: asks `pullRequests.reviewers`. Only for a pull request that is left for a person. */
export async function askReviewers({ deps, sha }: StageContext, { source, number }: FixPull): Promise<void> {
  const { reviewers } = deps.config.pullRequests;
  await tryQuietly(deps, "reviewers", number, () => deps.pulls.requestReviewers(`${sha}:${source}`, number, reviewers));
}
