import type { EffectKey } from "../ledger/entries.ts";
import type { Ledger, Reconciled } from "../ledger/ledger.ts";
import { nightOf } from "../report/night.ts";
import { describeError, isRefusal } from "./failure.ts";
import { machineParked, type RetryCandidate } from "./parked.ts";
import { shortSha } from "./types.ts";

/** Effect `<night>:<sha>:auto-retry`: a commit goes back into the queue by itself once per night. */
export function autoRetryKey(night: string, sha: string): EffectKey {
  return `${night}:${sha}:auto-retry`;
}

/** Whether an effect key is one of these, of this night. */
export function isAutoRetryOf(key: string, night: string): boolean {
  return key.startsWith(`${night}:`) && key.endsWith(":auto-retry");
}

export interface AutoRetryDeps {
  ledger: Ledger;
  /** The night of now, see `nightOf`. */
  night: string;
  log: (line: string) => void;
}

/** After a kill between the start of the effect and its end: whether the commit went back since. */
function retriedSince(ledger: Ledger, key: string, sha: string): Reconciled<string> {
  const entries = ledger.entries();
  const start = entries.findLastIndex((entry) => entry.type === "effect" && entry.key === key);
  const retry = entries.slice(start + 1).find((entry) => entry.type === "retry" && entry.sha === sha);
  return retry?.type === "retry" ? { happened: true, result: retry.from } : { happened: false };
}

/** Puts one commit back. Returns whether this call did it. */
async function retryOnce({ ledger, night, log }: AutoRetryDeps, { sha, from }: RetryCandidate): Promise<boolean> {
  const key = autoRetryKey(night, sha);
  let isDone = false;
  try {
    await ledger.once(
      key,
      () => {
        ledger.retry(sha, from);
        isDone = true;
        return from;
      },
      () => retriedSince(ledger, key, sha),
    );
  } catch (error) {
    log(`could not retry ${shortSha(sha)}: ${describeError(error)}`);
  }
  return isDone;
}

/**
 * At the start of a run: puts each commit that was parked this night for a machine reason back into
 * the queue, once per commit and night, as `nightaudit retry --machine` would. Not a commit with a
 * suspected bug, nor one that the model provider refused: waiting has not helped those. A guardrail,
 * such as a used-up budget or a refused permission, parks with the cause `commit`, so it is not
 * chosen either. Returns the SHAs that went back.
 */
export async function retryParkedByMachine(deps: AutoRetryDeps): Promise<string[]> {
  const { ledger, night, log } = deps;
  const chosen = machineParked(ledger).retryable.filter(
    ({ sha, step }) => nightOf(step.at) === night && !isRefusal(step.reason) && ledger.effectStatus(autoRetryKey(night, sha)).state !== "done",
  );
  const retried: string[] = [];
  for (const candidate of chosen) {
    if (await retryOnce(deps, candidate)) retried.push(candidate.sha);
  }
  if (retried.length > 0) {
    const commits = retried.length === 1 ? "1 commit" : `${String(retried.length)} commits`;
    log(`retrying ${commits} parked for a machine reason: ${retried.map(shortSha).join(", ")}`);
  }
  return retried;
}
