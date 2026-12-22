import { setTimeout as sleep } from "node:timers/promises";

/** Time, so that tests do not have to wait. */
export interface Clock {
  now(): Date;
  sleep(ms: number): Promise<void>;
  /** Calls `work` again and again until the returned function is called. Does not keep the process alive. */
  every(ms: number, work: () => void): () => void;
}

/** A length of time in words, such as `30 minutes`. A part of a minute counts as a whole one. */
export function inMinutes(ms: number): string {
  const minutes = Math.ceil(ms / 60_000);
  return `${String(minutes)} ${minutes === 1 ? "minute" : "minutes"}`;
}

export const systemClock: Clock = {
  now: () => new Date(),
  sleep: (ms) => sleep(ms),
  every: (ms, work) => {
    const timer = setInterval(work, ms).unref();
    return () => {
      clearInterval(timer);
    };
  },
};
