import { cherryPick, findCherryPick, type PickResult } from "../git/cherry-pick.ts";
import { CommandError, type Git } from "../git/command.ts";
import { commitsAfter, readCommit } from "../git/history.ts";
import { withWorktree } from "../git/worktree.ts";
import type { Ledger, Reconciled } from "../ledger/ledger.ts";
import {
  parseUpstream,
  remoteBranch,
  resolveSource,
  saveSource,
  type RemoteBranch,
  type ReplaySource,
} from "./source.ts";

/** Apart from the audit's ledger, which allows one writer: both run at the same time. */
export const REPLAY_LEDGER_FILE = ".nightaudit/replay.jsonl";

const REPLAY_BRANCH = "nightaudit/replay";
const RETRY_DELAYS_MS = [15_000, 60_000, 240_000];

export interface Clock {
  now(): Date;
  sleep(ms: number): Promise<void>;
}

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
}

export interface ReplaySummary {
  applied: number;
  skipped: number;
}

/** A fetch or push failed, so trying again later can help. */
class RemoteError extends Error {
  override readonly name = "RemoteError";
}

async function runRemote(git: Git, args: readonly string[]): Promise<void> {
  try {
    await git.run(args);
  } catch (error) {
    if (error instanceof CommandError) throw new RemoteError(error.message, { cause: error });
    throw error;
  }
}

async function fetchBranch(git: Git, { remote, branch, ref }: RemoteBranch): Promise<void> {
  const refspec = `+refs/heads/${branch}:${ref}`;
  await runRemote(git, ["fetch", "--quiet", "--no-tags", "--end-of-options", remote, refspec]);
}

async function resolveCommit(git: Git, revision: string): Promise<string> {
  return (await git.run(["rev-parse", "--verify", "--end-of-options", `${revision}^{commit}`])).trim();
}

/** Fetches upstream, remembers the source and lists its commits, oldest first. */
async function upstreamCommits(options: ReplayOptions, main: RemoteBranch): Promise<string[]> {
  const { git, ledger } = options;
  const source = resolveSource(ledger, options.source);
  const upstream = await parseUpstream(git, source.upstream);
  if (upstream.ref === main.ref) throw new Error(`cannot replay ${source.upstream} onto itself`);
  await fetchBranch(git, upstream);
  const from = await resolveCommit(git, source.from);
  if ((await git.run(["merge-base", from, upstream.ref]).catch(() => "")).trim() !== from) {
    throw new Error(`${source.from} is not a commit of ${source.upstream}`);
  }
  saveSource(ledger, { upstream: source.upstream, from });
  return commitsAfter(git, from, upstream.ref);
}

/** Works in a worktree on top of the remote's `main`, so the user's checkout is never touched. */
async function pickAndPush(git: Git, main: RemoteBranch, sha: string): Promise<PickResult> {
  await fetchBranch(git, main);
  const base = await resolveCommit(git, main.ref);
  return withWorktree(git, { branch: REPLAY_BRANCH, base }, async (worktree) => {
    const picked = await cherryPick(worktree, sha);
    if (picked.state === "applied") {
      // Never forced: when something else was merged meanwhile, this fails and is tried again.
      const target = `HEAD:refs/heads/${main.branch}`;
      await runRemote(worktree, ["-c", "core.hooksPath=/dev/null", "push", "--quiet", main.remote, target]);
    }
    return picked;
  });
}

async function findPushed(git: Git, main: RemoteBranch, sha: string): Promise<Reconciled<PickResult>> {
  await fetchBranch(git, main);
  const commit = await findCherryPick(git, sha, main.ref);
  return commit === undefined ? { happened: false } : { happened: true, result: { state: "applied", commit } };
}

async function withRetry<T>(work: () => Promise<T>, { clock, log }: ReplayOptions): Promise<T> {
  for (const delay of RETRY_DELAYS_MS) {
    try {
      return await work();
    } catch (error) {
      if (!(error instanceof RemoteError)) throw error;
      log(`${error.message}; trying again in ${String(delay / 1000)} s`);
      await clock.sleep(delay);
    }
  }
  return work();
}

async function replayCommit(options: ReplayOptions, main: RemoteBranch, sha: string): Promise<PickResult> {
  const { git, ledger, log } = options;
  const { subject } = await readCommit(git, sha);
  ledger.begin(`${sha}:replay`);
  const push = (): Promise<PickResult> =>
    ledger.once(
      `${sha}:replay:push`,
      () => pickAndPush(git, main, sha),
      () => findPushed(git, main, sha),
    );
  const result = await withRetry(push, options);
  if (result.state === "applied") {
    ledger.complete(`${sha}:replay`, { commit: result.commit });
    log(`replayed ${sha.slice(0, 7)} as ${result.commit.slice(0, 7)}: ${subject}`);
  } else {
    ledger.park(`${sha}:replay`, result.reason);
    log(`skipped  ${sha.slice(0, 7)} (${result.reason}): ${subject}`);
  }
  return result;
}

/**
 * Cherry-picks upstream commits onto the fork's `main`, one per interval, starting now and
 * continuing after the last one in the ledger. A commit that does not apply is recorded as
 * parked and the next one is tried right away. Ends early when upstream has no more commits.
 */
export async function replay(options: ReplayOptions): Promise<ReplaySummary> {
  const { ledger, clock, count, intervalMs } = options;
  const main = remoteBranch("origin", options.mainBranch);
  const summary: ReplaySummary = { applied: 0, skipped: 0 };
  let nextAt = 0;
  for (const sha of await upstreamCommits(options, main)) {
    if (summary.applied >= count) break;
    if (["done", "parked"].includes(ledger.status(`${sha}:replay`).state)) continue;
    const wait = nextAt - clock.now().getTime();
    if (wait > 0) await clock.sleep(wait);
    const startedAt = clock.now().getTime();
    const { state } = await replayCommit(options, main, sha);
    if (state === "applied") nextAt = startedAt + intervalMs;
    summary[state] += 1;
  }
  return summary;
}
