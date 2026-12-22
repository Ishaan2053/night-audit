import { basename } from "node:path";
import type { Git } from "../git/command.ts";
import { lastBeat, readBeats, restartsOf, type Beat } from "../heartbeat/beats.ts";
import type { ReportContext } from "./build.ts";

/** The last two parts of a path, such as `acme/shop`, when both are plain names. */
function ownerAndName(path: string): string | undefined {
  const parts = path.replace(/\/+$/, "").replace(/\.git$/, "").split("/").filter((part) => part !== "");
  const [owner, name] = parts.slice(-2);
  const plain = /^[\w.-]+$/;
  return owner !== undefined && name !== undefined && plain.test(owner) && plain.test(name) ? `${owner}/${name}` : undefined;
}

/**
 * `owner/name` from a remote URL, HTTPS, SSH or `host:path`, or else the folder's name. Never the
 * URL itself, so neither a host nor a token in it reaches the report.
 */
export function repositoryName(remoteUrl: string | undefined, dir: string): string {
  const url = remoteUrl?.trim() ?? "";
  // After the host: `https://user:token@host/a/b`, `ssh://git@host:22/a/b` or `git@host:a/b`.
  const path = /^[a-z][\w+.-]*:\/\/[^/]*\/(.*)$/i.exec(url)?.[1] ?? /^[^/:]+:(?!\/)(.*)$/.exec(url)?.[1];
  return (path === undefined ? undefined : ownerAndName(path)) ?? basename(dir.replace(/\/+$/, ""));
}

/** The time from the first to the last beat of the night. Undefined without two beats. */
export function runLength(beats: readonly Beat[]): number | undefined {
  const [first, last] = [beats[0], beats.at(-1)];
  if (first === undefined || last === undefined) return undefined;
  const ms = Date.parse(last.at) - Date.parse(first.at);
  return ms > 0 ? ms : undefined;
}

/** What the heartbeat log has about the run of the night. Empty when it cannot be read. */
function readRun(dir: string, night: string): Pick<ReportContext, "runMs" | "restarts"> {
  try {
    const beats = readBeats(dir, night);
    return { runMs: runLength(beats), restarts: restartsOf(beats, lastBeat(dir, night)) };
  } catch {
    return {};
  }
}

/** The repository from `origin`, and the length and the restarts of the run from the heartbeat log. A problem leaves a part out, or uses the folder's name. */
export async function readReportContext(git: Git, night: string): Promise<ReportContext> {
  let remote: string | undefined;
  try {
    remote = await git.run(["remote", "get-url", "origin"]);
  } catch {
    remote = undefined;
  }
  return { repository: repositoryName(remote, git.dir), ...readRun(git.dir, night) };
}
