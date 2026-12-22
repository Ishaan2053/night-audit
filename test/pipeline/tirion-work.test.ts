import { describe, expect, it } from "vitest";
import { commitWork } from "../../src/pipeline/tirion-work.ts";
import { DONE, parked } from "./world.ts";

function checkoutAt(head: string): { commits: string[]; commit: (message: string) => Promise<string> } {
  const commits: string[] = [];
  return {
    commits,
    commit: (message) => {
      commits.push(message);
      return Promise.resolve(head);
    },
  };
}

describe("commitWork", () => {
  it.each([
    ["a done run", DONE, false],
    ["an unverified run", parked("unverified", "x"), true],
  ])("commits the change of %s", async (_name, run, unverified) => {
    const checkout = checkoutAt("new");
    expect(await commitWork(checkout, run, "old", "fix: it")).toEqual({ state: "committed", head: "new", unverified });
    expect(checkout.commits).toEqual(["fix: it"]);
  });

  it("tells a done run without a change from an unverified one", async () => {
    expect(await commitWork(checkoutAt("old"), DONE, "old", "m")).toEqual({ state: "unchanged" });
    const stopped = { state: "stopped", reason: "Tirion stopped (unverified): x" };
    expect(await commitWork(checkoutAt("old"), parked("unverified", "x"), "old", "m")).toEqual(stopped);
  });

  it.each(["permission_fail", "budget_cap", "failed", "timeout"] as const)("does not commit after %s", async (reason) => {
    const checkout = checkoutAt("new");
    expect(await commitWork(checkout, parked(reason, "x"), "old", "m")).toEqual({ state: "stopped", reason: `Tirion stopped (${reason}): x` });
    expect(checkout.commits).toEqual([]);
  });

  it("throws a problem of the machine without a commit", async () => {
    const checkout = checkoutAt("new");
    await expect(commitWork(checkout, parked("connection-lost", "gone"), "old", "m")).rejects.toMatchObject({ failure: { cause: "machine" } });
    expect(checkout.commits).toEqual([]);
  });
});
