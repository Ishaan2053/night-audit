import { expect, it } from "vitest";
import { systemClock } from "../src/clock.ts";

it("repeats until it is stopped", async () => {
  let calls = 0;
  await new Promise<void>((resolve) => {
    const stop = systemClock.every(1, () => {
      calls += 1;
      if (calls < 3) return;
      stop();
      resolve();
    });
  });
  await systemClock.sleep(20);
  expect(calls).toBe(3);
});
