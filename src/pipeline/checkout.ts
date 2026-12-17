import type { FileRanges, RepoAdapter } from "../adapters/types.ts";
import type { Git } from "../git/command.ts";
import { withWorktree } from "../git/worktree.ts";
import { shortSha, type PipelineDeps, type StageContext } from "./types.ts";

export function detectAdapter({ adapters }: PipelineDeps, dir: string): RepoAdapter {
  const adapter = adapters.detect(dir);
  if (adapter === undefined) throw new Error("no supported language and test runner found in the repository");
  return adapter;
}

/** The branch for work on a commit. Git layer and guardrails accept only names like this. */
export function branchFor(sha: string, stage: string): string {
  return `nightaudit/${shortSha(sha)}-${stage}`;
}

/** Runs `work` in a worktree of `base`. A restarted step never gets the directory of the killed one. */
export function inCheckout<T>(
  { deps, attempt }: StageContext,
  branch: string,
  base: string,
  work: (worktree: Git, adapter: RepoAdapter) => Promise<T>,
): Promise<T> {
  return withWorktree(deps.git, { branch, base, attempt }, (worktree) =>
    work(worktree, detectAdapter(deps, worktree.dir)),
  );
}

/** Files with changed lines that are not tests. */
export function sourceFiles(files: readonly FileRanges[], adapter: RepoAdapter): FileRanges[] {
  return files.filter(({ path, ranges }) => ranges.length > 0 && !adapter.isTestPath(path));
}
