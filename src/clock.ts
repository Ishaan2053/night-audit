import { setTimeout as sleep } from "node:timers/promises";

/** Time, so that tests do not have to wait. */
export interface Clock {
  now(): Date;
  sleep(ms: number): Promise<void>;
}

export const systemClock: Clock = {
  now: () => new Date(),
  sleep: (ms) => sleep(ms),
};
