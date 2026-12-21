import { findCherryPick } from "../git/cherry-pick.ts";
import type { Git } from "../git/command.ts";
import { commitsAfter } from "../git/history.ts";
import { fetchBranch, remoteBranch, RemoteError, resolveCommit, type RemoteBranch } from "../git/remote.ts";
import type { Ledger } from "../ledger/ledger.ts";
import type { LedgerView } from "../ledger/view.ts";

/** Where replayed commits come from. */
export interface ReplaySource {
  /** `<remote>/<branch>` */
  upstream: string;
  /** Replay starts with the commit after this one. */
  from: string;
}

/** Splits `<remote>/<branch>` by the remotes that exist, since both names can contain a slash. */
export async function parseUpstream(git: Git, upstream: string): Promise<RemoteBranch> {
  const remotes = (await git.run(["remote"])).split("\n").filter((name) => name !== "");
  const remote = remotes.find((name) => upstream.startsWith(`${name}/`) && upstream.length > name.length + 1);
  if (remote === undefined) {
    const known = remotes.join(", ") || "none";
    throw new Error(`"${upstream}" is not <remote>/<branch> of a git remote (remotes: ${known})`);
  }
  return remoteBranch(remote, upstream.slice(remote.length + 1));
}

function savedSources(ledger: LedgerView): ReplaySource[] {
  return ledger.entries().flatMap((entry) =>
    entry.type === "step" && entry.state === "done" && entry.key.endsWith(":source")
      ? // Only `saveSource` records this stage.
        [entry.result as unknown as ReplaySource]
      : [],
  );
}

/** Fills in what was not given from the last replay in this repository. */
export function resolveSource(ledger: LedgerView, given: Partial<ReplaySource>): ReplaySource {
  const saved = savedSources(ledger).at(-1);
  const upstream = given.upstream ?? saved?.upstream;
  const from = given.from ?? saved?.from;
  if (upstream === undefined || from === undefined) {
    throw new Error("the first replay in a repository needs --upstream <remote/branch> and --from <sha>");
  }
  return { upstream, from };
}

/** Whether `main` has the commit: as an ancestor, or as a cherry-pick of it. */
async function mainContains(git: Git, main: RemoteBranch, sha: string): Promise<boolean> {
  const ancestor = await git.run(["merge-base", "--is-ancestor", sha, main.ref]).then(
    () => true,
    () => false,
  );
  return ancestor || (await findCherryPick(git, sha, main.ref)) !== undefined;
}

/**
 * Says why `--from` is wrong when `main` does not have the start commit, and which commit was probably
 * meant: its parent, when `main` has that.
 */
async function missingStart(git: Git, main: RemoteBranch, from: string): Promise<string | undefined> {
  // Away now, the remote is waited for at the first push; until then, `main` as last fetched will do.
  await fetchBranch(git, main).catch((error: unknown) => {
    if (!(error instanceof RemoteError)) throw error;
  });
  if (await mainContains(git, main, from)) return undefined;
  const problem =
    `main does not contain ${from.slice(0, 7)}. --from names the last upstream commit that is already in main; ` +
    "the commits after it are replayed.";
  const parent = (await git.run(["rev-parse", "--verify", "--quiet", `${from}^`]).catch(() => "")).trim();
  if (parent === "" || !(await mainContains(git, main, parent))) return problem;
  return `${problem} Did you mean ${parent.slice(0, 7)}, its parent?`;
}

/** What to do when `main` does not have the start commit: `fail` throws, `warn` hands the line over. */
export type MissingStart = "fail" | { warn: (line: string) => void };

/**
 * Fetches upstream and lists the commits after the starting point, oldest first, whether they were
 * replayed or not. The returned source has the full SHA. Writes nothing to the ledger. Before the
 * first commit of this source is replayed, checks that `main` has the start commit.
 */
export async function listUpstream(
  git: Git,
  ledger: LedgerView,
  given: Partial<ReplaySource>,
  main: RemoteBranch,
  onMissingStart: MissingStart = "fail",
): Promise<{ source: ReplaySource; commits: string[] }> {
  const source = resolveSource(ledger, given);
  const upstream = await parseUpstream(git, source.upstream);
  if (upstream.ref === main.ref) throw new Error(`cannot replay ${source.upstream} onto itself`);
  await fetchBranch(git, upstream);
  const from = await resolveCommit(git, source.from);
  if ((await git.run(["merge-base", from, upstream.ref]).catch(() => "")).trim() !== from) {
    throw new Error(`${source.from} is not a commit of ${source.upstream}`);
  }
  const commits = await commitsAfter(git, from, upstream.ref);
  const started = commits.some((sha) => ledger.status(`${sha}:replay`).state !== "none");
  const problem = started ? undefined : await missingStart(git, main, from);
  if (problem !== undefined) {
    if (onMissingStart === "fail") throw new Error(problem);
    onMissingStart.warn(problem);
  }
  return { source: { upstream: source.upstream, from }, commits };
}

export function saveSource(ledger: Ledger, { upstream, from }: ReplaySource): void {
  const saved = savedSources(ledger);
  const last = saved.at(-1);
  if (last?.upstream === upstream && last.from === from) return;
  // A finished step is final, so each change of source is a step of its own.
  const key = `replay-${String(saved.length + 1)}:source` as const;
  ledger.begin(key);
  ledger.complete(key, { upstream, from });
}
