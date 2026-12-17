import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { CliOptions } from "../../src/cli/parser.ts";
import { readBeats, type Beat } from "../../src/heartbeat/beats.ts";
import { planLimit } from "../../src/heartbeat/planned-end.ts";
import { LEDGER_FILE, openLedger } from "../../src/ledger/ledger.ts";
import { nightOf } from "../../src/report/night.ts";
import { CONFIG, SOURCE_FILE, World } from "../pipeline/world.ts";
import { TempFork } from "../replay/fork.ts";

const PIPELINE = fileURLToPath(new URL("../pipeline/pipeline-process.ts", import.meta.url));
const NIGHT = "2026-12-18";
const NEXT_NIGHT = "2026-12-19";
const HOUR = 3_600_000;
const SIX: CliOptions = { hours: "6" };
const FINISHED = { code: 0, err: [] };

let fork: TempFork;
let world: World;
let start: number;
beforeEach(() => {
  fork = new TempFork();
  fork.clone.write("nightaudit.yml", CONFIG);
  world = new World(fork.clone.dir, fork.origin);
  start = world.clock.now().getTime();
});
afterEach(() => {
  fork.remove();
});

/** Hours since the first start, at 20:00. */
function hour(): number {
  return (world.clock.now().getTime() - start) / HOUR;
}

/** The process is gone until that hour. */
function waitUntil(target: number): void {
  world.clock.skip((target - hour()) * HOUR);
}

function logFile(night: string): string {
  return join(fork.clone.dir, `.nightaudit/run-${night}.log`);
}

/** A run that is gone at that hour, while it waits for commits. */
async function runKilledAt(target: number, options: CliOptions): Promise<void> {
  world.clock.onSleep = () => {
    if (hour() >= target) throw new Error("killed");
  };
  expect(await world.run(options)).toEqual({ code: 1, err: [expect.stringContaining("killed")] });
  world.clock.onSleep = () => undefined;
  // A killed process does not write its end.
  const file = logFile(nightOf(world.clock.now()));
  const lines = readFileSync(file, "utf8").trimEnd().split("\n");
  expect(lines.pop()).toContain('"event":"end"');
  writeFileSync(file, `${lines.join("\n")}\n`);
}

function starts(night = NIGHT): Beat[] {
  return readBeats(fork.clone.dir, night).filter(({ event }) => event === "start");
}

function runLog(night = NIGHT): string {
  return readFileSync(join(fork.clone.dir, `reports/runlog-${night}.md`), "utf8");
}

function reportOnMain(night = NIGHT): string {
  return fork.clone.run("--git-dir", fork.origin, "show", `main:reports/${night}.md`);
}

// Hours of heartbeats, each written to the disk, and commits at the end of every run.
describe("the planned end", { timeout: 120_000 }, () => {
  it("is kept by every restart after a kill", async () => {
    await runKilledAt(2, SIX);
    waitUntil(3);
    await runKilledAt(4, SIX);
    waitUntil(4.5);
    expect(await world.run(SIX)).toEqual(FINISHED);
    expect(hour()).toBe(6);
    const until = "2026-12-19T02:00:00.000Z";
    expect(starts()).toMatchObject([{ until }, { until, isEndKept: true }, { until, isEndKept: true }]);
    expect(starts()[0]).not.toHaveProperty("isEndKept");
    expect(runLog()).toContain("20:00:00: run started, for 6 h, until 02:00\n");
    expect(runLog()).toContain("23:00:00: **restart**, until 02:00 (planned end kept after a restart): the run before");
    expect(world.lines).toContainEqual(expect.stringContaining("its planned end is kept: 02:00; --fresh plans a new one"));
  });

  it("has passed at the restart: reports what was finished and starts no new commit", async () => {
    fork.pushToOrigin(SOURCE_FILE, "fine\n");
    await runKilledAt(2, SIX);
    expect(fork.subjects().some((subject) => subject.includes("report"))).toBe(false);
    fork.pushToOrigin(SOURCE_FILE, "fine\nalso fine\n");
    waitUntil(7);
    expect(await world.run(SIX)).toEqual(FINISHED);
    expect(hour()).toBe(7);
    const [waiting = ""] = world.ledger.queue();
    expect(world.ledger.queue()).toHaveLength(1);
    expect(world.ledger.status(`${waiting}:intake`).state).toBe("none");
    expect(reportOnMain()).toContain("| Commits audited | 1 (");
    // The end of that run was clean.
    expect(await world.run(SIX)).toEqual(FINISHED);
    expect(hour()).toBe(13);
    expect(world.ledger.queue()).toEqual([]);
  });

  it("has passed at the restart: finishes the commit in progress", async () => {
    fork.pushToOrigin(SOURCE_FILE, "weak\n");
    const child = spawn(process.execPath, [PIPELINE, fork.clone.dir, fork.origin, "fixer: started", "none", "6"], { stdio: "ignore", timeout: 60_000 });
    expect((await once(child, "exit"))[1]).toBe("SIGKILL");
    world = new World(fork.clone.dir, fork.origin);
    fork.pushToOrigin("src/other.ts", "fine\n");
    waitUntil(7);
    expect(await world.run(SIX)).toEqual(FINISHED);
    expect(world.state).toMatchObject({ creates: 1, merges: 1 });
    expect(reportOnMain()).toContain("| Commits audited | 1 (");
    expect(world.ledger.queue().every((sha) => world.ledger.status(`${sha}:intake`).state === "none")).toBe(true);
  });

  it("is new after a clean end and after a handled error", async () => {
    expect(await world.run(SIX)).toEqual(FINISHED);
    expect(await world.run(SIX)).toEqual(FINISHED);
    expect(hour()).toBe(12);
    world.clock.onSleep = () => {
      throw new Error("handled");
    };
    expect((await world.run(SIX)).code).toBe(1);
    world.clock.onSleep = () => undefined;
    waitUntil(13);
    expect(await world.run(SIX)).toEqual(FINISHED);
    expect(hour()).toBe(19);
  });

  it.each<[string, CliOptions, number]>([
    ["other hours", { hours: "5" }, 8],
    ["--fresh", { hours: "6", fresh: true }, 9],
  ])("is new with %s", async (_name, options, end) => {
    await runKilledAt(2, SIX);
    waitUntil(3);
    expect(await world.run(options)).toEqual(FINISHED);
    expect(hour()).toBe(end);
    expect(runLog()).not.toContain("planned end kept");
  });

  it("is found in the log of the night before, after a run over noon", async () => {
    await runKilledAt(17, { hours: "18" });
    expect(starts(NEXT_NIGHT)).toEqual([]);
    waitUntil(17.5);
    expect(await world.run({ hours: "18" })).toEqual(FINISHED);
    expect(hour()).toBe(18);
    expect(runLog(NEXT_NIGHT)).toContain("until 14:00 (planned end kept after a restart)");
  });

  it("does not change when a second run is started", async () => {
    await runKilledAt(2, SIX);
    const before = readFileSync(logFile(NIGHT), "utf8");
    const ledger = openLedger(join(fork.clone.dir, LEDGER_FILE));
    try {
      expect(await world.run(SIX)).toEqual(FINISHED);
    } finally {
      ledger.close();
    }
    expect(world.lines.at(-1)).toContain("already active");
    expect(readFileSync(logFile(NIGHT), "utf8")).toBe(before);
  });

  it("does not stop the audit when the log cannot be read", async () => {
    mkdirSync(logFile(NIGHT), { recursive: true });
    expect(await world.run(SIX)).toEqual(FINISHED);
    expect(hour()).toBe(6);
    expect(world.lines[0]).toContain("could not read the planned end");
  });

  it("refuses --fresh without --hours", async () => {
    expect(await world.run({ fresh: true })).toEqual({ code: 2, err: [expect.stringContaining("--fresh needs --hours")] });
  });
});

describe("planLimit", () => {
  function writeStart(more: Partial<Beat>): void {
    const beat: Beat = { at: "2026-12-18T20:00:00.000Z", pid: 1, event: "start", doing: null, queue: 0, parked: 0, ...more };
    fork.clone.write(`.nightaudit/run-${NIGHT}.log`, `${JSON.stringify(beat)}\n`);
  }
  const plan = (now: string) => {
    const { end, isKept } = planLimit(fork.clone.dir, 6, new Date(now));
    return [end.toISOString(), isKept];
  };

  it("starts now in a new repository and after a run without a time limit", () => {
    expect(plan("2026-12-18T21:00:00Z")).toEqual(["2026-12-19T03:00:00.000Z", false]);
    writeStart({});
    expect(plan("2026-12-18T21:00:00Z")).toEqual(["2026-12-19T03:00:00.000Z", false]);
  });

  it.each([["no", {}], ["a damaged", { until: "soon" }]])("counts from the start when the beat has %s end", (_name, more) => {
    writeStart({ hours: 6, ...more });
    expect(plan("2026-12-18T23:00:00Z")).toEqual(["2026-12-19T02:00:00.000Z", true]);
  });

  it("keeps an end that has passed only until the night is over", () => {
    writeStart({ hours: 6, until: "2026-12-19T02:00:00.000Z" });
    expect(plan("2026-12-19T11:59:00Z")).toEqual(["2026-12-19T02:00:00.000Z", true]);
    expect(plan("2026-12-19T12:00:00Z")).toEqual(["2026-12-19T18:00:00.000Z", false]);
  });
});
