import type { Git } from "../git/command.ts";
import type { Ledger } from "../ledger/ledger.ts";

/** Where replayed commits come from. */
export interface ReplaySource {
  /** `<remote>/<branch>` */
  upstream: string;
  /** Replay starts with the commit after this one. */
  from: string;
}

export interface RemoteBranch {
  remote: string;
  branch: string;
  /** The remote-tracking ref. */
  ref: string;
}

export function remoteBranch(remote: string, branch: string): RemoteBranch {
  return { remote, branch, ref: `refs/remotes/${remote}/${branch}` };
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

function savedSources(ledger: Ledger): ReplaySource[] {
  return ledger.entries().flatMap((entry) =>
    entry.type === "step" && entry.state === "done" && entry.key.endsWith(":source")
      ? // Only `saveSource` records this stage.
        [entry.result as unknown as ReplaySource]
      : [],
  );
}

/** Fills in what was not given from the last replay in this repository. */
export function resolveSource(ledger: Ledger, given: Partial<ReplaySource>): ReplaySource {
  const saved = savedSources(ledger).at(-1);
  const upstream = given.upstream ?? saved?.upstream;
  const from = given.from ?? saved?.from;
  if (upstream === undefined || from === undefined) {
    throw new Error("the first replay in a repository needs --upstream <remote/branch> and --from <sha>");
  }
  return { upstream, from };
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
