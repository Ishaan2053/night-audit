import type { Clock } from "./clock.ts";

export interface RetryOptions {
  clock: Clock;
  log: (line: string) => void;
  /** Whether trying again can help. */
  isTemporary: (error: unknown) => boolean;
}

const RETRY_DELAYS_MS = [15_000, 60_000, 240_000];

/** Tries again after temporary errors, for about five minutes. */
export async function withRetry<T>(work: () => Promise<T>, { clock, log, isTemporary }: RetryOptions): Promise<T> {
  for (const delay of RETRY_DELAYS_MS) {
    try {
      return await work();
    } catch (error) {
      if (!isTemporary(error)) throw error;
      const problem = error instanceof Error ? error.message : String(error);
      log(`${problem}; trying again in ${String(delay / 1000)} s`);
      await clock.sleep(delay);
    }
  }
  return work();
}
