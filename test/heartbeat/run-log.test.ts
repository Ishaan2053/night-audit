import { describe, expect, it } from "vitest";
import type { Beat } from "../../src/heartbeat/beats.ts";
import { duration } from "../../src/heartbeat/format.ts";
import { renderRunLog } from "../../src/heartbeat/run-log.ts";
import { openStep } from "../../src/heartbeat/steps.ts";
import type { LedgerEntry } from "../../src/ledger/entries.ts";
import { agentNight, busyNight, busyNightWithAgents, NIGHT as REPORT_NIGHT } from "../report/night-ledger.ts";

const NIGHT = "2026-12-18";
const SHA = "abc1234def";

function at(time: string): string {
  return `2026-12-18T${time}:00.000Z`;
}

function beat(time: string, event: Beat["event"] = "beat", more: Partial<Beat> = {}): Beat {
  return { at: at(time), pid: 1, event, doing: null, queue: 0, parked: 0, ...more };
}

function render(beats: Beat[], entries: LedgerEntry[] = [], previous?: Beat): string {
  return renderRunLog({ night: NIGHT, beats, entries, previous, redact: (text) => text.replaceAll("hunter22", "[redacted]") });
}

describe("renderRunLog", () => {
  it("shows a quiet run", () => {
    expect(render([beat("20:00", "start", { hours: 7 }), beat("20:01"), beat("20:02", "beat", { doing: "abc1234 fixer" }), beat("20:03", "end")])).toBe(
      `# Night Audit run log, night of 2026-12-18

**Ran for 3 min**, from 2026-12-18 20:00:00 to 2026-12-18 20:03:00: 0 restarts after an interruption, 0 gaps longer than 3 min.

Written by the run itself. Times are local (UTC+00:00).

- Ended: 2026-12-18 20:03:00
- Longest time without a restart or gap: 3 min
- Restarts after an interruption: 0
- Gaps longer than 3 min: none
- Heartbeats, one per minute: 2, of which 1 while waiting because nothing was merged

## Run

- 2026-12-18 20:00:00: run started, for 7 h
- 2026-12-18 20:03:00: run ended

## Steps

No step was started.
`,
    );
  });

  it("flags a gap longer than three minutes, and only that", () => {
    const text = render([beat("20:00", "start"), beat("20:03"), beat("20:20"), beat("20:21")]);
    expect(text).toContain("- 2026-12-18 20:20:00: **gap**: no sign of life for 17 min, since 2026-12-18 20:03:00");
    expect(text).toContain("- Gaps longer than 3 min: **1**, 17 min in total");
    expect(text).toContain("- Longest time without a restart or gap: 3 min");
    expect(text).toContain("- Last sign of life: 2026-12-18 20:21:00");
  });

  it("tells a restart after a kill from a new start after an end", () => {
    const text = render([beat("20:00", "start"), beat("20:01"), beat("20:02", "start"), beat("20:03", "end"), beat("21:00", "start")]);
    expect(text).toContain("20:02:00: **restart**, until the queue is empty: the run before did not end properly, its last sign of life was at 2026-12-18 20:01:00");
    expect(text).toContain("21:00:00: run started, until the queue is empty");
    expect(text).toContain("- Restarts after an interruption: 1");
    expect(text).toContain("- Gaps longer than 3 min: none");
  });

  it("shows what a start cleaned up after the run before", () => {
    const cleaned = { processes: 2, tempDirs: 1, worktrees: 0 };
    expect(render([beat("20:00", "start", { hours: 7, cleaned })])).toContain(
      "20:00:00: run started, for 7 h; cleaned up after the last run: 2 processes, 1 temp folders, 0 worktrees",
    );
  });

  it("continues from the night before, without hiding a gap around noon", () => {
    const previous = beat("11:59");
    expect(render([beat("12:00")], [], previous)).toContain("Continues from the night before.");
    expect(render([beat("12:30")], [], previous)).toContain("**gap**: no sign of life for 31 min");
    expect(render([], [])).toContain("- No heartbeat");
  });

  it("lists every start of a step, with its result", () => {
    const key = (stage: string): string => `${SHA}:${stage}`;
    const entries: LedgerEntry[] = [
      { at: at("11:00"), type: "step", key: key("intake"), state: "started" },
      { at: at("11:01"), type: "step", key: key("intake"), state: "done", result: {} },
      { at: at("20:00"), type: "step", key: key("fixer"), state: "started" },
      { at: at("20:05"), type: "step", key: key("fixer"), state: "started" },
      { at: at("20:15"), type: "step", key: key("fixer"), state: "done", result: {} },
      { at: at("20:15"), type: "step", key: key("gatekeeper"), state: "started" },
      { at: at("20:16"), type: "step", key: key("gatekeeper"), state: "parked", reason: "a | b hunter22" },
      { at: at("20:17"), type: "step", key: `batch-${SHA}:reporter`, state: "started" },
    ];
    const rows = render([beat("20:00", "start")], entries).split("\n").filter((line) => line.startsWith("| 2026"));
    expect(rows).toEqual([
      "| 2026-12-18 20:00:00 |  |  | abc1234 fixer | **interrupted**, started again later |",
      "| 2026-12-18 20:05:00 | 2026-12-18 20:15:00 | 10 min | abc1234 fixer | done |",
      String.raw`| 2026-12-18 20:15:00 | 2026-12-18 20:16:00 | 1 min | abc1234 gatekeeper | parked: ${"`"}a \| b [redacted]${"`"} |`,
      "| 2026-12-18 20:17:00 |  |  | reporter | not finished |",
    ]);
  });

  it("tells a step that was tried again from an interrupted one", () => {
    const step = { type: "step", key: `${SHA}:fixer` } as const;
    const entries: LedgerEntry[] = [
      { at: at("20:00"), ...step, state: "started" },
      { at: at("20:01"), ...step, state: "retrying", reason: "disk | full hunter22" },
      { at: at("20:02"), ...step, state: "started" },
      { at: at("20:03"), ...step, state: "parked", reason: "gone" },
      { at: at("20:04"), type: "retry", sha: SHA, from: "fixer" },
      { at: at("20:05"), ...step, state: "started" },
    ];
    const results = render([beat("20:00", "start")], entries).split("\n").filter((line) => line.startsWith("| 2026"));
    expect(results).toEqual([
      String.raw`| 2026-12-18 20:00:00 | 2026-12-18 20:01:00 | 1 min | abc1234 fixer | failed, tried again: ${"`"}disk \| full [redacted]${"`"} |`,
      "| 2026-12-18 20:02:00 | 2026-12-18 20:03:00 | 1 min | abc1234 fixer | parked: `gone` |",
      "| 2026-12-18 20:05:00 |  |  | abc1234 fixer | not finished |",
    ]);
    // The wait before the next try is not a time in which nothing was merged.
    expect(openStep(entries.slice(0, 2))).toMatchObject({ label: "abc1234 fixer", state: "retrying", endedAt: at("20:01") });
    expect(openStep(entries.slice(0, 5))).toBeUndefined();
  });

  it("has the Omega line of the report, and none without agent runs", () => {
    const omega = "- Omega: 4 agent runs, 7 model calls, 41k tokens, 2 used fixed rules";
    const runLog = (entries: LedgerEntry[]): string =>
      renderRunLog({ night: REPORT_NIGHT, beats: [], entries, redact: (text) => text });
    const lines = runLog(busyNightWithAgents()).split("\n");
    expect(lines[2]).toBe("No heartbeat");
    expect(lines.slice(6, 12)).toEqual([
      "- No heartbeat",
      "- Longest time without a restart or gap: 0 s",
      "- Restarts after an interruption: 0",
      "- Gaps longer than 3 min: none",
      "- Heartbeats, one per minute: 0, of which 0 while waiting because nothing was merged",
      omega,
    ]);
    expect(runLog(busyNight())).not.toContain("Omega");
  });

  it("shows the table of agents under its own heading, redacted, and none without agent runs", () => {
    const runLog = (entries: LedgerEntry[]): string =>
      renderRunLog({ night: REPORT_NIGHT, beats: [], entries, redact: (text) => text.replaceAll("hunter22", "[redacted]") });
    const text = runLog(agentNight("rules", "a | b hunter22"));
    const agents = text.slice(text.indexOf("## Agents"));
    expect(agents).toBe(
      [
        "## Agents",
        "",
        "| Agent | Commits | Model | Fixed rules | Guardrail blocks | Calls | Tokens | Last reason for fixed rules |",
        "| --- | --- | --- | --- | --- | --- | --- | --- |",
        String.raw`| analyst | 2 | 0 | 2 | 0 | 4 | 0 | ${"`"}claude reported an error a \| b [redacted]${"`"} |`,
        String.raw`| triage | 2 | 0 | 2 | 0 | 2 | 0 | ${"`"}claude reported an error a \| b [redacted]${"`"} |`,
        String.raw`| reviewer | 1 | 0 | 1 | 0 | 1 | 0 | ${"`"}claude reported an error a \| b [redacted]${"`"} |`,
        "| repair-brief | 0 | 0 | 0 | 0 | 0 | 0 |  |",
        "",
      ].join("\n"),
    );
    expect(runLog(busyNight())).not.toContain("## Agents");
  });

  it("opens with how long the run lasted, with its restarts and gaps", () => {
    const headline = (beats: Beat[]): string | undefined => render(beats).split("\n")[2];
    expect(headline([beat("20:00", "start"), beat("20:01"), beat("20:02", "start"), beat("20:10"), beat("20:11"), beat("21:35", "end")])).toBe(
      "**Ran for 1 h 35 min**, from 2026-12-18 20:00:00 to 2026-12-18 21:35:00: 1 restarts after an interruption, 2 gaps longer than 3 min.",
    );
    expect(headline([beat("20:00", "start"), beat("20:01"), beat("20:02", "end")])).toBe(
      "**Ran for 2 min**, from 2026-12-18 20:00:00 to 2026-12-18 20:02:00: 0 restarts after an interruption, 0 gaps longer than 3 min.",
    );
    expect(headline([])).toBe("No heartbeat");
  });

  describe("collapses quick steps", () => {
    const seconds = (from: number): string => new Date(Date.parse(at("20:00")) + from * 1000).toISOString();
    /** A step of commit `sha` that starts `from` seconds after 20:00 and takes `took` seconds. */
    const step = (sha: string, stage: string, from: number, took: number, end: "done" | "parked" = "done"): LedgerEntry[] => {
      const key = `${sha}000:${stage}`;
      const ended: LedgerEntry =
        end === "done" ? { at: seconds(from + took), type: "step", key, state: "done", result: {} } : { at: seconds(from + took), type: "step", key, state: "parked", reason: "why" };
      return [{ at: seconds(from), type: "step", key, state: "started" }, ended];
    };
    const quick = (shas: string[], from = 0): LedgerEntry[] =>
      shas.flatMap((sha, index) => [...step(sha, "intake", from + index * 4, 1), ...step(sha, "analyst", from + index * 4 + 2, 2)]);
    const rows = (entries: LedgerEntry[]): string[] => render([beat("20:00", "start")], entries).split("\n").filter((line) => line.startsWith("| 2026"));

    it("makes one row of six quick steps of three commits", () => {
      expect(rows(quick(["aaaaaaa", "bbbbbbb", "ccccccc"]))).toEqual([
        "| 2026-12-18 20:00:00 | 2026-12-18 20:00:12 | 9 s | 6 quick steps (aaaaaaa, bbbbbbb, ccccccc) | done |",
      ]);
    });

    it("splits them at a slow step, and keeps a single quick step as its own row", () => {
      const entries = [...quick(["aaaaaaa", "bbbbbbb"]), ...step("bbbbbbb", "fixer", 8, 10), ...step("ccccccc", "intake", 18, 1)];
      expect(rows(entries)).toEqual([
        "| 2026-12-18 20:00:00 | 2026-12-18 20:00:08 | 6 s | 4 quick steps (aaaaaaa, bbbbbbb) | done |",
        "| 2026-12-18 20:00:08 | 2026-12-18 20:00:18 | 10 s | bbbbbbb fixer | done |",
        "| 2026-12-18 20:00:18 | 2026-12-18 20:00:19 | 1 s | ccccccc intake | done |",
      ]);
    });

    it("never collapses a parked step", () => {
      const entries = [...quick(["aaaaaaa"]), ...step("bbbbbbb", "gatekeeper", 4, 1, "parked"), ...quick(["ccccccc"], 6)];
      expect(rows(entries)).toEqual([
        "| 2026-12-18 20:00:00 | 2026-12-18 20:00:04 | 3 s | 2 quick steps (aaaaaaa) | done |",
        "| 2026-12-18 20:00:04 | 2026-12-18 20:00:05 | 1 s | bbbbbbb gatekeeper | parked: `why` |",
        "| 2026-12-18 20:00:06 | 2026-12-18 20:00:10 | 3 s | 2 quick steps (ccccccc) | done |",
      ]);
    });

    it("names at most five commits", () => {
      const shas = ["1111111", "2222222", "3333333", "4444444", "5555555", "6666666", "7777777"];
      expect(rows(quick(shas))[0]).toContain("| 14 quick steps (1111111, 2222222, 3333333, 4444444, 5555555, +2 more) | done |");
    });

    it("names no commit for quick steps of a batch", () => {
      const batch = (from: number): LedgerEntry[] => [
        { at: seconds(from), type: "step", key: "batch-aaa:reporter", state: "started" },
        { at: seconds(from + 1), type: "step", key: "batch-aaa:reporter", state: "done", result: {} },
      ];
      expect(rows([...batch(0), ...batch(2)])[0]).toContain("| 2 quick steps | done |");
    });
  });

  it("says why a run failed", () => {
    expect(render([beat("20:00", "end", { problem: "disk full" })])).toContain("run ended with a problem: `disk full`");
  });
});

describe("duration", () => {
  it.each([[-5, "0 s"], [45_000, "45 s"], [60_000, "1 min"], [6 * 3_600_000 + 300_000, "6 h 5 min"]])("shows %d ms as %s", (ms, text) => {
    expect(duration(ms)).toBe(text);
  });
});
