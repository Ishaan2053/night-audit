import { expect, it } from "vitest";
import { inMinutes, systemClock } from "../src/clock.ts";

it.each([
  [60_000, "1 minute"],
  [20_000, "1 minute"],
  [45 * 60_000, "45 minutes"],
])("writes %i ms as %s", (ms, text) => {
  expect(inMinutes(ms)).toBe(text);
});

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
