import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runStatus } from "../../src/cli/status.ts";
import { lastBeat, readBeats } from "../../src/heartbeat/beats.ts";
import { BrokenInstall, CONFIG, DONE, parked, SOURCE_FILE, TEST_FILE, World, write } from "../pipeline/world.ts";
import { TempFork } from "../replay/fork.ts";

const NIGHT = "2026-12-18";
const MINUTE = 60_000;

let fork: TempFork;
let world: World;
beforeEach(() => {
  fork = new TempFork();
  fork.clone.write("nightaudit.yml", CONFIG);
  world = new World(fork.clone.dir, fork.origin);
});
afterEach(() => {
  fork.remove();
});

function runLog(night = NIGHT): string {
  return readFileSync(join(fork.clone.dir, `reports/runlog-${night}.md`), "utf8");
}

function beats(night = NIGHT) {
  return readBeats(fork.clone.dir, night);
}

function linesWith(text: string): string[] {
  return world.lines.filter((line) => line.includes(text));
}

/** Merges a commit at the start of the given sleep, counted from 1. */
function mergeAtSleep(merges: Readonly<Record<number, string>>): void {
  world.clock.onSleep = () => {
    const source = merges[world.clock.sleeps.length];
    if (source !== undefined) fork.pushToOrigin(SOURCE_FILE, source);
  };
}

describe("nightaudit run --hours", () => {
  it("first cleans up what the run before left, and logs it", async () => {
    const stale = join(fork.clone.dir, ".nightaudit/worktrees/abc1234-fixer");
    mkdirSync(join(stale, "src"), { recursive: true });
    expect(await world.run({ hours: "0.1" })).toEqual({ code: 0, err: [] });
    const line = "cleaned up after the last run: 0 processes, 0 temp folders, 1 worktrees";
    expect(linesWith(line)).toHaveLength(1);
    expect(existsSync(stale)).toBe(false);
    expect(runLog()).toContain(`run started, for 0.1 h, until 20:06; ${line}`);
    expect(beats()[0]?.cleaned).toEqual({ processes: 0, tempDirs: 0, worktrees: 1 });
  });

  it("looks for new commits until the time is up, then reports once", async () => {
    fork.pushToOrigin(SOURCE_FILE, "fine\n");
    mergeAtSleep({ 3: "fine\nalso fine\n" });
    expect(await world.run({ hours: "1" })).toEqual({ code: 0, err: [] });
    expect(world.clock.sleeps).toEqual(Array(12).fill(5 * MINUTE));
    expect(world.ledger.entries().filter(({ type }) => type === "queued")).toHaveLength(2);
    expect(linesWith("nothing merged")).toHaveLength(10);
    expect(linesWith("the time is up: 2 commits audited, 0 left")).toHaveLength(1);
    expect(linesWith("report committed")).toHaveLength(1);
  });

  it("finishes the commit in progress and leaves the others for the next run", async () => {
    fork.pushToOrigin(SOURCE_FILE, "fine\n");
    await world.run();
    fork.pushToOrigin(SOURCE_FILE, "fine\nweak\n");
    fork.pushToOrigin("src/other.ts", "fine\n");
    world.tirion = async ({ cwd }) => {
      await world.clock.sleep(20 * MINUTE);
      write(cwd, TEST_FILE, "kills\n");
      return DONE;
    };
    await world.run({ hours: "0.25" });
    expect(world.state.merges).toBe(1);
    expect(linesWith("1 commits audited, 1 left for the next run")).toHaveLength(1);
    expect(world.ledger.queue()).toHaveLength(1);
    expect(await world.run()).toEqual({ code: 0, err: [] });
    expect(world.ledger.queue()).toEqual([]);
    expect(world.ledger.parked()).toEqual([]);
  });

  it("survives a lost connection", async () => {
    fork.pushToOrigin(SOURCE_FILE, "fine\n");
    const away = `${fork.origin}-away`;
    renameSync(fork.origin, away);
    let isBack = false;
    world.clock.onSleep = () => {
      // Longer than the retries of one look.
      if (world.clock.sleeps.length < 5 || isBack) return;
      renameSync(away, fork.origin);
      isBack = true;
    };
    expect(await world.run({ hours: "1" })).toEqual({ code: 0, err: [] });
    expect(linesWith("could not look for new commits")).toHaveLength(1);
    expect(linesWith("the time is up: 1 commits audited")).toHaveLength(1);
  });

  it("does not report a quiet night when it could not look", async () => {
    fork.clone.run("remote", "set-url", "origin", `${fork.origin}-gone`);
    const { code, err } = await world.run({ hours: "0.1" });
    expect([code, err]).toEqual([1, [expect.stringContaining("git fetch")]]);
    expect(linesWith("report")).toEqual([]);
    expect(beats().at(-1)).toMatchObject({ event: "end", problem: expect.stringContaining("git fetch") as string });
  });
});

describe("the heartbeat", () => {
  it("has one line per minute, also during a long step", async () => {
    fork.pushToOrigin(SOURCE_FILE, "weak\n");
    world.tirion = async ({ cwd }) => {
      await world.clock.sleep(10 * MINUTE);
      write(cwd, TEST_FILE, "kills\n");
      return DONE;
    };
    await world.run({ hours: "0.5" });
    const sha = fork.clone.run("rev-parse", "HEAD").slice(0, 7);
    expect(beats()[0]).toMatchObject({ event: "start", hours: 0.5, pid: process.pid, queue: 0 });
    const minutes = beats().filter(({ event }) => event === "beat");
    expect(minutes).toHaveLength(30);
    expect(minutes.filter(({ doing }) => doing === `${sha} fixer`)).toHaveLength(10);
    expect(minutes.at(-1)).toMatchObject({ doing: null, queue: 0 });
    expect(runLog()).toContain("- Gaps longer than 3 min: none");
    expect(runLog()).toContain("- Longest time without a restart or gap: 30 min");
    expect(runLog()).toContain(`| ${sha} fixer | done |`);
  });

  it("shows when the computer slept", async () => {
    world.clock.onSleep = () => {
      if (world.clock.sleeps.length === 2) world.clock.skip(40 * MINUTE);
    };
    await world.run({ hours: "1" });
    expect(runLog()).toContain("**gap**: no sign of life for 41 min");
  });

  it("goes on after a line that a power cut left half written", async () => {
    await world.run();
    appendFileSync(join(fork.clone.dir, `.nightaudit/run-${NIGHT}.log`), '{"at":"2026-12-18T20:0');
    await world.run();
    expect(beats().map(({ event }) => event)).toEqual(["start", "end", "start", "end"]);
  });

  it("starts a new file at noon", async () => {
    await world.clock.sleep(15.5 * 60 * MINUTE);
    await world.run({ hours: "1" });
    expect(beats()[0]?.event).toBe("start");
    expect(beats("2026-12-19").at(-1)?.event).toBe("end");
    expect(runLog("2026-12-19")).toContain("- Gaps longer than 3 min: none");
    expect(lastBeat(fork.clone.dir, "2026-12-19")).toEqual(beats().at(-1));
  });

  it("does not stop the audit when it cannot be written", async () => {
    mkdirSync(join(fork.clone.dir, `.nightaudit/run-${NIGHT}.log`), { recursive: true });
    fork.pushToOrigin(SOURCE_FILE, "fine\n");
    expect(await world.run()).toEqual({ code: 0, err: [] });
    expect(linesWith("could not write the heartbeat")).toHaveLength(2);
  });
});

describe("nightaudit status", () => {
  function status(isAlive = true): string {
    const out: string[] = [];
    const output = { out: (line: string) => out.push(line), err: (line: string) => out.push(line) };
    expect(runStatus(fork.clone.dir, world.env, output, { clock: world.clock, isAlive: () => isAlive })).toBe(0);
    return out.join("\n");
  }

  it("works before the first run", () => {
    expect(status()).toBe("Run:      none yet\nStep:     none\nAudited:  nothing yet\nQueue:    0\nParked:   0");
  });

  it("shows a run that is alive, silent or dead", async () => {
    fork.pushToOrigin(SOURCE_FILE, "weak\n");
    const seen: string[] = [];
    world.tirion = async ({ cwd }) => {
      await world.clock.sleep(90_000);
      seen.push(status(), status(false));
      world.clock.skip(10 * MINUTE);
      seen.push(status());
      write(cwd, TEST_FILE, "kills\n");
      return DONE;
    };
    await world.run();
    const sha = fork.clone.run("rev-parse", "HEAD").slice(0, 7);
    expect(seen[0]).toContain(`running (pid ${String(process.pid)}); last heartbeat 30 s ago`);
    expect(seen[0]).toContain(`Step:     ${sha} fixer, started 2026-12-18 20:00:00`);
    expect(seen[0]).toContain(`Queue:    1\n  ${sha}`);
    expect(seen[1]).toContain("did not end properly");
    expect(seen[2]).toContain("no sign of life");
    expect(status()).toContain("not running; ended 0 s ago");
    expect(status()).toContain(`Audited:  up to ${sha}`);
  });

  it("lists parked steps without secrets", async () => {
    world.env = { GITHUB_TOKEN: "very-secret-value" };
    fork.pushToOrigin(SOURCE_FILE, "weak\n");
    world.tirion = () => parked("failed", "refused very-secret-value");
    await world.run();
    expect(status()).toMatch(/Parked: {3}1\n {2}\w{7} gatekeeper, 2026-12-18 20:00:00: .*refused \[redacted\]/);
    expect(status()).not.toContain("machine");
  });

  it("marks what the machine failed and names the command", async () => {
    fork.pushToOrigin(SOURCE_FILE, "weak\n");
    world.adapter = (dir) => new BrokenInstall(dir);
    await world.run();
    expect(status()).toMatch(/\w{7} mutator \(machine\), 2026-12-18 .*EXDEV.*\n.*'nightaudit retry --machine'/);
  });

  it("recognises a process by its number", () => {
    const out: string[] = [];
    const line = (pid: number): string => `${JSON.stringify({ at: new Date().toISOString(), pid, event: "beat", doing: null, queue: 0, parked: 0 })}\n`;
    const show = (): void => {
      runStatus(fork.clone.dir, {}, { out: (text) => out.push(text), err: (text) => out.push(text) });
    };
    const file = ".nightaudit/run-2026-12-18.log";
    fork.clone.write(file, line(process.pid));
    show();
    // Above the highest process number of Linux and macOS.
    fork.clone.write(file, line(99_999_999));
    show();
    expect(out.filter((text) => text.startsWith("Run:"))).toEqual([expect.stringContaining("running (pid"), expect.stringContaining("did not end properly")]);
  });
});
