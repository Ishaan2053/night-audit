import type { Clock } from "../clock.ts";
import { cherryPick, findCherryPick, type PickResult } from "../git/cherry-pick.ts";
import type { Git } from "../git/command.ts";
import { scopedFiles } from "../config/scope.ts";
import { changedFiles, readCommit } from "../git/history.ts";
import { fetchBranch, pushCommit, remoteBranch, RemoteError, resolveCommit, type RemoteBranch } from "../git/remote.ts";
import { withWorktree } from "../git/worktree.ts";
import type { Ledger, Reconciled } from "../ledger/ledger.ts";
import { withRetry } from "../retry.ts";
import { listUpstream, saveSource, type ReplaySource } from "./source.ts";

/** Apart from the audit's ledger, which allows one writer: both run at the same time. */
export const REPLAY_LEDGER_FILE = ".nightaudit/replay.jsonl";

const REPLAY_BRANCH = "nightaudit/replay";

export interface ReplayOptions {
  /** The fork: commits are pushed to its `origin`. */
  git: Git;
  ledger: Ledger;
  clock: Clock;
  log: (line: string) => void;
  mainBranch: string;
  /** What is left out comes from the last replay. */
  source: Partial<ReplaySource>;
  /** Stop after this many applied commits. Skipped ones do not count. */
  count: number;
  intervalMs: number;
  /**
   * The globs of `scope.include`, given with `--skip-unscoped`. Commits without code in scope are then
   * parked without being picked or waited for, and do not count.
   */
  skipUnscoped?: { include: readonly string[] };
}

export interface ReplaySummary {
  applied: number;
  skipped: number;
  /** Left out with `skipUnscoped`: no code in scope. */
  unscoped: number;
}

/** Fetches upstream, remembers the source and lists its commits, oldest first. */
async function upstreamCommits(options: ReplayOptions, main: RemoteBranch): Promise<string[]> {
  const { source, commits } = await listUpstream(options.git, options.ledger, options.source, main);
  saveSource(options.ledger, source);
  return commits;
}

/** Works in a worktree on top of the remote's `main`, so the user's checkout is never touched. */
async function pickAndPush(git: Git, main: RemoteBranch, sha: string): Promise<PickResult> {
  await fetchBranch(git, main);
  const base = await resolveCommit(git, main.ref);
  return withWorktree(git, { branch: REPLAY_BRANCH, base }, async (worktree) => {
    const picked = await cherryPick(worktree, sha);
    if (picked.state === "applied") {
      // Never forced: when something else was merged meanwhile, this fails and is tried again.
      await pushCommit(worktree, "HEAD", main.remote, main.branch);
    }
    return picked;
  });
}

async function findPushed(git: Git, main: RemoteBranch, sha: string): Promise<Reconciled<PickResult>> {
  await fetchBranch(git, main);
  const commit = await findCherryPick(git, sha, main.ref);
  return commit === undefined ? { happened: false } : { happened: true, result: { state: "applied", commit } };
}

async function replayCommit(options: ReplayOptions, main: RemoteBranch, sha: string): Promise<PickResult> {
  const { git, ledger, log, clock } = options;
  const { subject } = await readCommit(git, sha);
  ledger.begin(`${sha}:replay`);
  const push = (): Promise<PickResult> =>
    ledger.once(
      `${sha}:replay:push`,
      () => pickAndPush(git, main, sha),
      () => findPushed(git, main, sha),
    );
  const result = await withRetry(push, { clock, log, isTemporary: (error) => error instanceof RemoteError });
  if (result.state === "applied") {
    ledger.complete(`${sha}:replay`, { commit: result.commit });
    log(`replayed ${sha.slice(0, 7)} as ${result.commit.slice(0, 7)}: ${subject}`);
  } else {
    ledger.park(`${sha}:replay`, result.reason);
    log(`skipped  ${sha.slice(0, 7)} (${result.reason}): ${subject}`);
  }
  return result;
}

/** With `skipUnscoped`, parks a commit without code in scope, for good. Returns whether it did. */
async function leaveOutUnscoped(options: ReplayOptions, sha: string): Promise<boolean> {
  const { git, ledger, log, skipUnscoped } = options;
  if (skipUnscoped === undefined) return false;
  if (scopedFiles(skipUnscoped.include, await changedFiles(git, sha)).length > 0) return false;
  const { subject } = await readCommit(git, sha);
  ledger.begin(`${sha}:replay`);
  ledger.park(`${sha}:replay`, "no code in scope");
  log(`left out ${sha.slice(0, 7)} (no code in scope): ${subject}`);
  return true;
}

/**
 * Cherry-picks upstream commits onto the fork's `main`, one per interval, starting now and
 * continuing after the last one in the ledger. A commit that does not apply is recorded as
 * parked and the next one is tried right away. Ends early when upstream has no more commits.
 */
export async function replay(options: ReplayOptions): Promise<ReplaySummary> {
  const { ledger, clock, count, intervalMs } = options;
  const main = remoteBranch("origin", options.mainBranch);
  const summary: ReplaySummary = { applied: 0, skipped: 0, unscoped: 0 };
  let nextAt = 0;
  for (const sha of await upstreamCommits(options, main)) {
    if (summary.applied >= count) break;
    if (["done", "parked"].includes(ledger.status(`${sha}:replay`).state)) continue;
    if (await leaveOutUnscoped(options, sha)) {
      summary.unscoped += 1;
      continue;
    }
    const wait = nextAt - clock.now().getTime();
    if (wait > 0) await clock.sleep(wait);
    const startedAt = clock.now().getTime();
    const { state } = await replayCommit(options, main, sha);
    if (state === "applied") nextAt = startedAt + intervalMs;
    summary[state] += 1;
  }
  return summary;
}
