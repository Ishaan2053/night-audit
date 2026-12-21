import { scopedFiles } from "../config/scope.ts";
import { cherryPick, findCherryPick } from "../git/cherry-pick.ts";
import type { Git } from "../git/command.ts";
import { changedFiles, readCommit } from "../git/history.ts";
import { fetchBranch, remoteBranch, resolveCommit, type RemoteBranch } from "../git/remote.ts";
import { withDetachedWorktree } from "../git/worktree.ts";
import { readLedger, type LedgerView } from "../ledger/view.ts";
import { listUpstream, type ReplaySource } from "./source.ts";

export interface PlanOptions {
  /** The fork: its `origin` has the `main` that commits would be pushed to. */
  git: Git;
  /** The replay's ledger. It is only read, and may be missing or in use. */
  ledgerPath: string;
  mainBranch: string;
  /** What is left out comes from the last replay. */
  source: Partial<ReplaySource>;
  /** The globs of `scope.include`. */
  include: readonly string[];
}

export interface PlannedCommit {
  /** The upstream commit. */
  sha: string;
  subject: string;
  /** Changed files in scope, without deleted ones. */
  files: number;
  /** Added and modified lines in those files. */
  lines: number;
  /** `clean`, or the reason why replay will skip the commit. */
  pick: string;
}

export interface ReplayPlan {
  /** The commits still to be replayed, oldest first. */
  commits: PlannedCommit[];
  applied: number;
  skipped: number;
  /** Why `replay` would refuse to start: `main` does not have the start commit. */
  warning?: string;
}

/**
 * The remote's `main` and the ledger at the same moment. A replay that is alive writes to its ledger
 * before and after each push, so when the ledger stayed the same, `main` belongs to it.
 */
async function readPosition({ git, ledgerPath }: PlanOptions, main: RemoteBranch): Promise<{ base: string; ledger: LedgerView }> {
  let ledger = readLedger(ledgerPath);
  for (;;) {
    await fetchBranch(git, main);
    const base = await resolveCommit(git, main.ref);
    const latest = readLedger(ledgerPath);
    if (latest.entries().length === ledger.entries().length) return { base, ledger };
    ledger = latest;
  }
}

/** Where a commit stands. One that was pushed but not recorded counts as applied, as in `replay`. */
async function stateOf(git: Git, ledger: LedgerView, base: string, sha: string): Promise<"applied" | "skipped" | "remaining"> {
  const { state } = ledger.status(`${sha}:replay`);
  if (state === "done") return "applied";
  if (state === "parked") return "skipped";
  if (ledger.effectStatus(`${sha}:replay:push`).state === "none") return "remaining";
  return (await findCherryPick(git, sha, base)) === undefined ? "remaining" : "applied";
}

/** Picks a commit on top of those before it. After one that does not apply, the worktree is clean again. */
async function tryPick(worktree: Git, sha: string): Promise<string> {
  const picked = await cherryPick(worktree, sha);
  if (picked.state === "applied") return "clean";
  await worktree.run(["cherry-pick", "--abort"]);
  return picked.reason;
}

async function planCommit(worktree: Git, include: readonly string[], sha: string): Promise<PlannedCommit> {
  const { subject } = await readCommit(worktree, sha);
  const files = scopedFiles(include, await changedFiles(worktree, sha));
  const lines = files.flatMap(({ ranges }) => ranges).reduce((sum, { start, end }) => sum + end - start + 1, 0);
  return { sha, subject, files: files.length, lines, pick: await tryPick(worktree, sha) };
}

/**
 * Shows what `replay` would do with the commits that are left. Fetches, but pushes nothing, writes
 * nothing to the ledger and leaves no branch or worktree. Also works while a replay is alive.
 */
export async function planReplay(options: PlanOptions): Promise<ReplayPlan> {
  const { git, include } = options;
  const main = remoteBranch("origin", options.mainBranch);
  const { base, ledger } = await readPosition(options, main);
  const plan: ReplayPlan = { commits: [], applied: 0, skipped: 0 };
  const remaining: string[] = [];
  const warn = (line: string): void => {
    plan.warning = line;
  };
  for (const sha of (await listUpstream(git, ledger, options.source, main, { warn })).commits) {
    const state = await stateOf(git, ledger, base, sha);
    if (state === "remaining") remaining.push(sha);
    else plan[state] += 1;
  }
  if (remaining.length === 0) return plan;
  await withDetachedWorktree(git, base, async (worktree) => {
    for (const sha of remaining) plan.commits.push(await planCommit(worktree, include, sha));
  });
  return plan;
}
