import type { TirionRun } from "../tirion/run.ts";
import { classifyTirion, StepFailure } from "./failure.ts";
import type { FixCheckout } from "./fix-checkout.ts";

/** What a run of Tirion left in the worktree. */
export type TirionWork =
  /** Must still pass Night Audit's checks. `unverified`: a check that Tirion chose itself still failed. */
  | { state: "committed"; head: string; unverified: boolean }
  | { state: "unchanged" }
  | { state: "stopped"; reason: string };

/**
 * Commits what a run left. A run parked as `unverified` counts as done when it changed something:
 * its own check may have failed before the change too, so only Night Audit's checks decide. Any other
 * parked run is stopped without a commit. Throws a `StepFailure` for a problem of the machine.
 */
export async function commitWork(
  checkout: Pick<FixCheckout, "commit">,
  run: TirionRun,
  previous: string,
  message: string,
): Promise<TirionWork> {
  const reason = run.status === "parked" ? `Tirion stopped (${run.reason}): ${run.detail}` : undefined;
  const unverified = run.status === "parked" && run.reason === "unverified";
  if (reason !== undefined && !unverified) {
    const failure = classifyTirion(run);
    if (failure !== undefined) throw new StepFailure(reason, failure);
    return { state: "stopped", reason };
  }
  const head = await checkout.commit(message);
  if (head !== previous) return { state: "committed", head, unverified };
  return reason === undefined ? { state: "unchanged" } : { state: "stopped", reason };
}

/** Call it when the checks accepted the work: the log then says why an unfinished run was used. */
export function logAccepted(log: (line: string) => void, what: string, unverified: boolean): void {
  if (unverified) log(`${what}: Tirion's own check had failed, but Night Audit's checks passed, so the work is accepted`);
}
