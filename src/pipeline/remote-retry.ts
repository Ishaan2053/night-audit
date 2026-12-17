import { CommandError } from "../git/command.ts";
import { RemoteError } from "../git/remote.ts";
import { withRetry } from "../retry.ts";
import type { PipelineDeps } from "./types.ts";

/** In the message of a git or gh command. */
export const NETWORK_PROBLEM =
  /HTTP (?:429|5\d\d)|rate limit|time(?:d )?out|connection|error connecting|could not resolve|network|\bEOF\b/i;

/** Whether a git or GitHub operation failed in a way that can be over later. */
export function isTemporary(error: unknown): error is Error {
  if (error instanceof RemoteError) return true;
  return error instanceof CommandError && NETWORK_PROBLEM.test(error.message);
}

/**
 * Repeats a git or GitHub operation after a connection problem. An operation with an effect must
 * go through the ledger's `once`, which first looks up whether the failed try worked after all.
 */
export function retryRemote<T>({ clock, log }: Pick<PipelineDeps, "clock" | "log">, work: () => Promise<T>): Promise<T> {
  return withRetry(work, { clock, log, isTemporary });
}
