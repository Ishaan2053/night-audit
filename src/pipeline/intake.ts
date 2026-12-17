import { posix } from "node:path";
import type { FileRanges } from "../adapters/types.ts";
import { isAgentAuthored } from "../git/authorship.ts";
import { linesFrom } from "../git/blame.ts";
import { changedFiles, commitsAfter, readCommit } from "../git/history.ts";
import { touchedPaths } from "../git/diff.ts";
import { fetchBranch, remoteBranch, resolveCommit } from "../git/remote.ts";
import { asRecord, asText } from "../adapters/json.ts";
import type { LedgerView } from "../ledger/view.ts";
import { isReportPath } from "../report/files.ts";
import { retryRemote } from "./remote-retry.ts";
import type { IntakeResult, PipelineDeps, StageContext } from "./types.ts";

/** Fetches `main` and returns its newest commit. The local branch does not move. */
async function fetchMain(deps: PipelineDeps): Promise<{ ref: string; head: string }> {
  const main = remoteBranch("origin", deps.config.mainBranch);
  await retryRemote(deps, () => fetchBranch(deps.git, main));
  return { ref: main.ref, head: await resolveCommit(deps.git, main.ref) };
}

/** The merges that Night Audit made itself. Their pull requests were already checked. */
function ownMerges(ledger: LedgerView): Set<string> {
  const merges = ledger.entries().flatMap((entry) =>
    entry.type === "effect" && entry.state === "done" && entry.key.endsWith(":merge")
      ? [asText(asRecord(entry.result)["mergeCommit"])]
      : [],
  );
  return new Set(merges);
}

/**
 * Whether a commit changes only Night Audit's reports. From git, not from the ledger: a kill can come
 * between the push of a report and its entry.
 */
async function isReportCommit({ git, config }: PipelineDeps, sha: string): Promise<boolean> {
  const paths = touchedPaths(await changedFiles(git, sha));
  return paths.length > 0 && paths.every((path) => isReportPath(config.report.markdownDir, path));
}

/** The full SHA of the commit given with `--since`. Throws when it is not part of `main`. */
async function resolveSince({ git, config }: PipelineDeps, since: string, head: string): Promise<string> {
  const problem = `${since} is not a commit of ${config.mainBranch}`;
  let sha: string;
  let common: string;
  try {
    sha = await resolveCommit(git, since);
    common = (await git.run(["merge-base", sha, head])).trim();
  } catch (error) {
    throw new Error(problem, { cause: error });
  }
  if (common !== sha) throw new Error(problem);
  return sha;
}

/**
 * Queues the commits that reached `main` after `since` or, without it, after the newest one in the
 * queue. In a new ledger there is none, so the audit starts with the newest commit of `main`.
 */
export async function queueNewCommits(deps: PipelineDeps): Promise<void> {
  const { git, ledger } = deps;
  const { ref, head } = await fetchMain(deps);
  const start =
    deps.since === undefined
      ? ledger.entries().findLast((entry) => entry.type === "queued")?.sha
      : await resolveSince(deps, deps.since, head);
  if (start === undefined) {
    ledger.enqueue([head]);
    return;
  }
  const own = ownMerges(ledger);
  for (const sha of await commitsAfter(git, start, ref)) {
    // The last check is slow, and this runs at every poll.
    if (!ledger.isQueued(sha) && !own.has(sha) && !(await isReportCommit(deps, sha))) ledger.enqueue([sha]);
  }
}

/** Reads the commit and finds its lines in the current `main`. */
export async function intakeStage({ deps, sha }: StageContext): Promise<IntakeResult> {
  const { git, config } = deps;
  const { head: base } = await fetchMain(deps);
  // Without this, a rewritten history would look like a commit without changes.
  if ((await git.run(["merge-base", sha, base])).trim() !== sha) {
    throw new Error(`the commit is no longer part of ${config.mainBranch}`);
  }
  const commit = await readCommit(git, sha);
  const inScope = (path: string): boolean => config.scope.include.some((glob) => posix.matchesGlob(path, glob));
  const files: FileRanges[] = [];
  for (const { path, status } of await changedFiles(git, sha)) {
    if (status === "deleted" || !inScope(path)) continue;
    const ranges = await linesFrom(git, sha, path, base);
    if (ranges !== undefined) files.push({ path, ranges });
  }
  return { subject: commit.subject, agentAuthored: isAgentAuthored(commit), base, files };
}
