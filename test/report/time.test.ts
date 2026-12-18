import { describe, expect, it } from "vitest";
import type { LedgerEntry } from "../../src/ledger/entries.ts";
import { buildReport } from "../../src/report/build.ts";
import { stepTime, timeUsed } from "../../src/report/time.ts";
import { busyNight, done, entry, NIGHT, parkedStep } from "./night-ledger.ts";

const [A, B] = ["a".repeat(40), "b".repeat(40)];
const at = (time: string): string => `2026-12-18T${time}:00.000Z`;
const started = (key: string, time: string): LedgerEntry => entry({ type: "step", key, state: "started" }, at(time));

/** A: 30 min intake, an interrupted mutator start, then 2 h 5 min of mutator and a parked fixer of 20 min. */
function steps(): LedgerEntry[] {
  return [
    started(`${A}:intake`, "20:00"),
    done(`${A}:intake`, {}, at("20:30")),
    started(`${A}:mutator`, "20:30"),
    // Killed here: this start has no end.
    started(`${A}:mutator`, "21:00"),
    done(`${A}:mutator`, {}, at("23:05")),
    started(`${A}:fixer`, "23:05"),
    parkedStep(`${A}:fixer`, "x", at("23:25")),
    // Another commit and the batch step do not count.
    started(`${B}:intake`, "20:00"),
    done(`${B}:intake`, {}, at("22:00")),
    started(`batch-${A}:reporter`, "23:30"),
    done(`batch-${A}:reporter`, {}, at("23:40")),
    // Still running.
    started(`${A}:gatekeeper`, "23:25"),
  ];
}

describe("time used", () => {
  it("sums the steps with an end of the commits of the report", () => {
    expect(stepTime(steps(), [A])).toBe((30 + 125 + 20) * 60_000);
    expect(stepTime(steps(), [A, B])).toBe((175 + 120) * 60_000);
    expect(stepTime(steps(), [])).toBe(0);
  });

  it("says how long the work and the waiting lasted", () => {
    const report = buildReport([], NIGHT);
    const stepMs = stepTime(steps(), [A]);
    expect(timeUsed({ ...report, stepMs, used: { ...report.used, minutes: 100.2 } })).toBe("working 1 h 40 min, waiting 1 h 15 min");
    expect(timeUsed({ ...report, stepMs: 60_000, used: { ...report.used, minutes: 5 } })).toBe("working 5 min, waiting 0 s");
  });

  it("is in the report of a night", () => {
    const entries = [started(`${"1".repeat(40)}:intake`, "19:00"), ...busyNight()];
    expect(buildReport(entries, NIGHT).stepMs).toBe(60 * 60_000);
  });
});
