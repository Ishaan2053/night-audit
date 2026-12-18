import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { CliOptions } from "../../src/cli/parser.ts";
import { runSchedule, type ScheduleOverrides } from "../../src/cli/schedule.ts";
import { systemClock } from "../../src/clock.ts";
import { openLedger } from "../../src/ledger/ledger.ts";
import { acquireLock } from "../../src/ledger/lock.ts";

const NIGHT: CliOptions = { at: "23:00", hours: "7" };
const OTHERS = "5 4 * * * backup\n";
const CONFIG = "repo: acme/shop\nsonar:\n  organization: acme\n  projectKey: acme_shop\n";

let cwd: string;
let table: string;
let now: string;
let runs: string[];
let exitCode: number;
beforeEach(() => {
  cwd = mkdtempSync(join(tmpdir(), "nightaudit-schedule-"));
  writeFileSync(join(cwd, "nightaudit.yml"), CONFIG);
  table = OTHERS;
  now = "2026-12-17T12:00:00Z";
  runs = [];
  exitCode = 0;
});
afterEach(() => {
  rmSync(cwd, { recursive: true, force: true });
});

async function schedule(action: string, options: CliOptions = {}, overrides: ScheduleOverrides = {}) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runSchedule(
    cwd,
    { HOME: cwd, PATH: "/my/bin", SONAR_TOKEN: "secret-value" },
    { action, options },
    { out: (line) => out.push(line), err: (line) => err.push(line) },
    {
      crontab: {
        read: () => Promise.resolve(table),
        write: (text) => {
          table = text;
          return Promise.resolve();
        },
      },
      clock: { ...systemClock, now: () => new Date(now) },
      platform: "linux",
      cronPid: () => 42,
      startRun: (hours, path) => {
        runs.push(`${hours} ${path}`);
        return Promise.resolve(exitCode);
      },
      ...overrides,
    },
  );
  return { code, out: out.join("\n"), err: err.join("\n") };
}

describe("schedule install", () => {
  it("adds the entry and keeps the settings, without any secret", async () => {
    writeFileSync(join(cwd, ".nightaudit.env"), "");
    const result = await schedule("install", NIGHT);
    expect(result).toEqual({ code: 0, out: "Scheduled: every night at 23:00 for 7 h. Next start: 2026-12-17 23:00:00", err: "" });
    expect(table.startsWith(`${OTHERS}0,15,30,45 * * * * cd '${cwd}' && `)).toBe(true);
    const settings = readFileSync(join(cwd, ".nightaudit/schedule.json"), "utf8");
    expect(JSON.parse(settings)).toEqual({ at: "23:00", hours: 7, path: "/my/bin" });
    expect(table + settings).not.toContain("secret-value");
  });

  it("warns when cron or the secrets are missing, and says when tonight's run is still to come", async () => {
    now = "2026-12-18T01:00:00Z";
    const { code, out, err } = await schedule("install", NIGHT, { cronPid: () => undefined });
    expect(code).toBe(0);
    expect(out).toContain("tonight's has begun");
    expect(err).toContain("sudo service cron start");
    expect(err).toContain("~/.nightaudit.env does not exist");
  });

  it.each<[string, CliOptions]>([
    ["--at", { hours: "7" }],
    ["--hours", { at: "23:00" }],
    ["--at", { at: "25:00", hours: "7" }],
    ["at most 24", { at: "23:00", hours: "25" }],
  ])("refuses options and names %s", async (message, options) => {
    expect(await schedule("install", options)).toMatchObject({ code: 2, err: expect.stringContaining(message) as string });
    expect(table).toBe(OTHERS);
  });

  it("changes nothing without a config, or when the crontab cannot be read", async () => {
    const crontab = { read: () => Promise.reject(new Error("denied")), write: () => expect.fail("written") };
    expect(await schedule("install", NIGHT, { crontab })).toMatchObject({ code: 1, err: "nightaudit schedule: denied" });
    rmSync(join(cwd, "nightaudit.yml"));
    expect(await schedule("install", NIGHT)).toMatchObject({ code: 1, err: expect.stringContaining("nightaudit init") as string });
    expect([table, existsSync(join(cwd, ".nightaudit"))]).toEqual([OTHERS, false]);
  });

  it("refuses a CLI in the npx cache and advises a clone, before it writes anything", async () => {
    const cli = "/home/me/.npm/_npx/0123abcd/node_modules/night-audit/dist/cli/index.js";
    expect(await schedule("install", NIGHT, { cli })).toMatchObject({ code: 1, err: expect.stringContaining("clone") as string });
    expect([table, existsSync(join(cwd, ".nightaudit"))]).toEqual([OTHERS, false]);
  });

  it("puts the given CLI in the entry", async () => {
    await schedule("install", NIGHT, { cli: "/opt/night-audit/dist/cli/index.js" });
    expect(table).toContain("'/opt/night-audit/dist/cli/index.js' schedule tick");
  });
});

describe("schedule remove", () => {
  it("leaves the crontab as it was", async () => {
    await schedule("install", NIGHT);
    expect((await schedule("remove")).out).toContain("Removed");
    expect([table, existsSync(join(cwd, ".nightaudit/schedule.json"))]).toEqual([OTHERS, false]);
    expect(await schedule("remove")).toMatchObject({ code: 0, out: expect.stringContaining("Nothing to remove") as string });
  });

  it("takes no options", async () => {
    expect(await schedule("remove", NIGHT)).toMatchObject({ code: 2 });
  });
});

describe("schedule status", () => {
  it("shows the schedule, the last night and the cron service", async () => {
    expect((await schedule("status")).out).toBe("Schedule: not installed");
    await schedule("install", NIGHT);
    expect((await schedule("status")).out).toContain("Last:     none yet\nCron:     running (pid 42)");
    now = "2026-12-17T23:00:02Z";
    await schedule("tick");
    now = "2026-12-18T12:00:00Z";
    const { out } = await schedule("status", {}, { platform: "darwin" });
    expect(out).toContain("Next:     2026-12-18 23:00:00\nLast:     2026-12-17 23:00:00, finished\nCron:     started by macOS");
  });

  it("shows why a night failed", async () => {
    await schedule("install", NIGHT);
    now = "2026-12-17T23:00:02Z";
    exitCode = 1;
    await schedule("tick");
    expect((await schedule("status")).out).toContain("2026-12-17 23:00:00, failed: ");
  });

  it("reports lost settings", async () => {
    await schedule("install", NIGHT);
    rmSync(join(cwd, ".nightaudit"), { recursive: true });
    expect(await schedule("status")).toMatchObject({ code: 1, err: expect.stringContaining("install' again") as string });
  });
});

describe("schedule tick", () => {
  it("starts the run once per night, for the rest of it", async () => {
    await schedule("install", NIGHT);
    expect(await schedule("tick")).toEqual({ code: 0, out: "", err: "" });
    now = "2026-12-18T00:30:00Z";
    expect((await schedule("tick")).out).toContain("night of 2026-12-17 23:00:00: run --hours 5.500");
    await schedule("tick");
    expect(runs).toEqual(["5.500 /my/bin"]);
  });

  it("fails with the run and tries again", async () => {
    await schedule("install", NIGHT);
    now = "2026-12-17T23:00:02Z";
    exitCode = 1;
    expect(await schedule("tick")).toMatchObject({ code: 1, err: expect.stringContaining("exit code 1") as string });
    exitCode = 0;
    expect(await schedule("tick")).toMatchObject({ code: 0, err: "" });
    expect(runs).toHaveLength(2);
  });

  it("waits while a run or another tick is active, and keeps the night due", async () => {
    await schedule("install", NIGHT);
    now = "2026-12-17T23:00:02Z";
    const ledger = openLedger(join(cwd, ".nightaudit/ledger.jsonl"));
    expect(await schedule("tick")).toEqual({ code: 0, out: "", err: "" });
    ledger.close();
    const release = acquireLock(join(cwd, ".nightaudit/schedule"));
    expect(await schedule("tick")).toEqual({ code: 0, out: "", err: "" });
    release();
    expect(runs).toEqual([]);
    await schedule("tick");
    expect(runs).toHaveLength(1);
  });

  it("needs an installed schedule", async () => {
    mkdirSync(join(cwd, ".nightaudit"));
    expect(await schedule("tick")).toMatchObject({ code: 1, err: expect.stringContaining("nothing is scheduled") as string });
  });
});
