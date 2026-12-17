import { describe, expect, it } from "vitest";
import { CommandError } from "../../src/git/command.ts";
import { RemoteError } from "../../src/git/remote.ts";
import { retryRemote } from "../../src/pipeline/remote-retry.ts";
import type { PipelineDeps } from "../../src/pipeline/types.ts";
import { FakeClock } from "../replay/fork.ts";

/** Fails with `error` until it was called `failures` times. Returns the number of calls. */
async function callsUntilDone(error: Error, failures: number): Promise<number> {
  let calls = 0;
  const deps = { clock: new FakeClock(), log: () => undefined } as unknown as PipelineDeps;
  await retryRemote(deps, () => {
    calls += 1;
    return calls <= failures ? Promise.reject(error) : Promise.resolve();
  }).catch(() => undefined);
  return calls;
}

describe("retryRemote", () => {
  it.each([
    new RemoteError("git fetch failed"),
    new CommandError("gh pr view", "failed", "HTTP 502: Bad Gateway"),
    new CommandError("gh pr view", "failed", "error connecting to api.github.com"),
    new CommandError("gh pr view", "failed", "API rate limit exceeded"),
  ])("tries again after %s", async (error) => {
    expect(await callsUntilDone(error, 2)).toBe(3);
    expect(await callsUntilDone(error, 99)).toBe(4);
  });

  it.each([
    new CommandError("gh pr merge", "failed", "Pull request is not mergeable"),
    new Error("connection of another kind"),
  ])("does not repeat %s", async (error) => {
    expect(await callsUntilDone(error, 2)).toBe(1);
  });
});
