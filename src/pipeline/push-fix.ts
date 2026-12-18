import { pushCommit, remoteHead } from "../git/remote.ts";
import type { JsonValue, LedgerEntry } from "../ledger/entries.ts";
import type { PullRequestRef } from "../git/github.ts";
import type { PushedFix } from "./pull-text.ts";
import { retryRemote } from "./remote-retry.ts";
import { shortSha, type FixSource, type StageContext } from "./types.ts";

export const REMOTE = "origin";

export type PushEffect = "push" | "push-repair";

type PushTarget = Pick<PushedFix, "source" | "branch" | "head">;

/** The head that a push effect recorded. */
function pushedHead(result: JsonValue): string | undefined {
  if (typeof result !== "object" || result === null || Array.isArray(result)) return undefined;
  const { head } = result as { readonly head?: JsonValue };
  return typeof head === "string" ? head : undefined;
}

/** Effect `<sha>:<source>:push:<short head>`, or `<sha>:<source>:push` in a ledger from before the head was in the key. */
function isPush(entry: LedgerEntry, sha: string, source: FixSource, effect: PushEffect): entry is Extract<LedgerEntry, { state: "done" }> {
  if (entry.type !== "effect" || entry.state !== "done") return false;
  const key = `${sha}:${source}:${effect}`;
  return entry.key === key || entry.key.startsWith(`${key}:`);
}

/** The heads that were pushed for a fix, in the order of the ledger, with their place in it. */
function pushes({ deps, sha }: StageContext, source: FixSource, effect: PushEffect = "push"): { index: number; head: string }[] {
  return deps.ledger.entries().flatMap((entry, index) => {
    const head = isPush(entry, sha, source, effect) ? pushedHead(entry.result) : undefined;
    return head === undefined ? [] : [{ index, head }];
  });
}

/** Pushes `head`. When the remote has another head, a retry made the fix again: replace it, with a lease on what was read. */
async function pushHead({ deps }: StageContext, branch: string, head: string): Promise<void> {
  const current = await remoteHead(deps.git, REMOTE, branch);
  if (current === head) return;
  await pushCommit(deps.git, head, REMOTE, branch, current);
}

/**
 * Effect `<sha>:<source>:push:<short head>`, or `push-repair` for the head of a repair. With the head in
 * the key, a fix that `nightaudit retry` made again is pushed, and a restart does not push it twice.
 */
export async function pushFix(context: StageContext, { source, branch, head }: PushTarget, effect: PushEffect = "push"): Promise<void> {
  const { deps, sha } = context;
  // A ledger from before the head was in the key: its push counts for its own head only.
  const old = deps.ledger.effectStatus(`${sha}:${source}:${effect}`);
  if (old.state === "done" && pushedHead(old.result) === head) return;
  await retryRemote(deps, () =>
    deps.ledger.once(
      `${sha}:${source}:${effect}:${shortSha(head)}`,
      async () => {
        await pushHead(context, branch, head);
        return { head };
      },
      async () => ((await remoteHead(deps.git, REMOTE, branch)) === head ? { happened: true, result: { head } } : { happened: false }),
    ),
  );
}

/** Whether another head of this fix was pushed before: a retry made it again. */
export function isRetriedFix(context: StageContext, { source, head }: Pick<PushedFix, "source" | "head">): boolean {
  return pushes(context, source).some((pushed) => pushed.head !== head);
}

/**
 * Whether the recorded repair of this fix was made for `head`. One that was recorded before `head` was
 * first pushed repaired the fix that a retry replaced.
 */
export function isRepairOf(context: StageContext, { source, head }: Pick<PushedFix, "source" | "head">): boolean {
  const key = `${context.sha}:${source}:repair`;
  const repairedAt = context.deps.ledger.entries().findLastIndex((entry) => entry.type === "effect" && entry.state === "done" && entry.key === key);
  const pushedAt = pushes(context, source).find((pushed) => pushed.head === head)?.index ?? -1;
  return repairedAt > pushedAt;
}

/** Tells the pull request that a retry pushed a new head. Effect `<sha>:<source>:comment-retry-<short head>`. */
export async function commentRetried(context: StageContext, { source, head }: Pick<PushedFix, "source" | "head">, pull: PullRequestRef): Promise<void> {
  const { deps, sha } = context;
  const short = shortSha(head);
  const body = `Night Audit retried this fix: new head ${short}.`;
  await retryRemote(deps, () => deps.pulls.comment(`${sha}:${source}`, `retry-${short}`, pull.number, body));
}
