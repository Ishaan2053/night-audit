import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { SqliteDurableRunStore } from "@future-agi/omega-core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { latestNight, NIGHTS_FILE, tick, type TickOptions } from "../../src/schedule/nights.ts";

const START = "2026-12-17T23:00:00.000Z";

let repo: string;
let worked: string[];
beforeEach(() => {
  repo = mkdtempSync(join(tmpdir(), "nightaudit-nights-"));
  mkdirSync(join(repo, ".nightaudit"));
  worked = [];
});
afterEach(() => {
  rmSync(repo, { recursive: true, force: true });
});

function tickAt(now: string, options: Partial<TickOptions> = {}) {
  const work = (start: Date): Promise<void> => {
    worked.push(start.toISOString());
    return Promise.resolve();
  };
  return tick({ repo, now: new Date(now), due: new Date(START), work, ...options });
}

const fail = (): Promise<void> => {
  worked.push("failed");
  return Promise.reject(new Error("no token"));
};

describe("tick", () => {
  it("runs a night once, however often cron starts it", async () => {
    expect(await tickAt("2026-12-17T23:00:03Z")).toEqual([{ start: START, status: "succeeded" }]);
    expect(await tickAt("2026-12-17T23:15:03Z")).toEqual([]);
    expect(worked).toEqual([START]);
    expect(await latestNight(repo)).toEqual({ start: START, status: "succeeded" });
  });

  it("runs the next night too", async () => {
    await tickAt("2026-12-17T23:00:03Z");
    await tickAt("2026-12-18T23:00:03Z", { due: new Date("2026-12-18T23:00:00Z") });
    expect(worked).toEqual([START, "2026-12-18T23:00:00.000Z"]);
  });

  it("does nothing when no night is due", async () => {
    expect(await tickAt("2026-12-18T12:00:00Z", { due: undefined })).toEqual([]);
    expect(await latestNight(repo)).toBeUndefined();
  });

  it("tries a failed night three times", async () => {
    const nights = [];
    for (const minute of ["00", "15", "30", "45"]) nights.push(await tickAt(`2026-12-17T23:${minute}:03Z`, { work: fail }));
    expect(nights.map((list) => list.map(({ status }) => status))).toEqual([["failed"], ["failed"], ["failed"], []]);
    expect(worked).toHaveLength(3);
    expect((await latestNight(repo))?.error).toContain("no token");
  });

  it("continues a night whose process was killed, also when it is no longer due", async () => {
    await tickAt("2026-12-17T23:00:03Z");
    const store = await SqliteDurableRunStore.open(join(repo, NIGHTS_FILE));
    const [record] = await store.list();
    // What a kill leaves behind.
    const { agent, input, metadata } = record ?? expect.fail("no record");
    await store.create({ agent, input, status: "running", ...(metadata && { metadata }) });
    store.close();
    await sleep(60);
    expect(await tickAt("2026-12-18T09:00:00Z", { due: undefined, staleMs: 30 })).toEqual([{ start: START, status: "succeeded" }]);
    expect(worked).toEqual([START, START]);
  });
});

describe("latestNight", () => {
  it("is undefined before the first tick", async () => {
    expect(await latestNight(repo)).toBeUndefined();
  });
});
