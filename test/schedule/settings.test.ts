import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  hoursLeft,
  hoursOption,
  lastStart,
  loadSettings,
  nextStart,
  parseAt,
  removeSettings,
  saveSettings,
  SETTINGS_FILE,
} from "../../src/schedule/settings.ts";

describe("parseAt", () => {
  it("reads a time of day", () => {
    expect(parseAt("23:00")).toEqual({ hour: 23, minute: 0 });
    expect(parseAt("7:05")).toEqual({ hour: 7, minute: 5 });
  });

  it.each(["24:00", "23:60", "23", "23:0", "11pm", " 23:00", ""])("refuses '%s'", (text) => {
    expect(() => parseAt(text)).toThrow("--at");
  });
});

describe("start times", () => {
  const at = { hour: 23, minute: 0 };
  const iso = (date: Date): string => date.toISOString();

  it.each([
    ["2026-12-17T22:59:59Z", "2026-12-16T23:00:00.000Z", "2026-12-17T23:00:00.000Z"],
    ["2026-12-17T23:00:00Z", "2026-12-17T23:00:00.000Z", "2026-12-18T23:00:00.000Z"],
    ["2027-01-01T03:00:00Z", "2026-12-31T23:00:00.000Z", "2027-01-01T23:00:00.000Z"],
  ])("at %s are %s and %s", (now, last, next) => {
    expect([iso(lastStart(at, new Date(now))), iso(nextStart(at, new Date(now)))]).toEqual([last, next]);
  });

  it("follow daylight saving time", () => {
    const zone = process.env["TZ"];
    process.env["TZ"] = "Europe/Berlin";
    try {
      // The clocks change in the night to 29 March 2026.
      expect(iso(lastStart(at, new Date("2026-03-28T23:00:00Z")))).toBe("2026-03-28T22:00:00.000Z");
      expect(iso(nextStart(at, new Date("2026-03-28T23:00:00Z")))).toBe("2026-03-29T21:00:00.000Z");
    } finally {
      process.env["TZ"] = zone;
    }
  });

  it("leave the rest of the night after an interruption", () => {
    const start = new Date("2026-12-17T23:00:00Z");
    expect(hoursLeft(start, 7, new Date("2026-12-18T01:30:00Z"))).toBe(4.5);
    expect(hoursLeft(start, 7, new Date("2026-12-18T08:00:00Z"))).toBe(-2);
    expect([hoursOption(4.5), hoursOption(-2)]).toEqual(["4.500", "0.001"]);
  });
});

describe("settings file", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "nightaudit-schedule-"));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("is saved, read and removed", () => {
    expect(loadSettings(dir)).toBeUndefined();
    saveSettings(dir, { at: "23:00", hours: 7, path: "/usr/bin" });
    expect(loadSettings(dir)).toEqual({ at: "23:00", hours: 7, path: "/usr/bin" });
    removeSettings(dir);
    expect(loadSettings(dir)).toBeUndefined();
  });

  it("is reported when damaged", () => {
    saveSettings(dir, { at: "23:00", hours: 7, path: "" });
    writeFileSync(join(dir, SETTINGS_FILE), '{"at":"23:00"}');
    expect(() => loadSettings(dir)).toThrow("damaged");
  });
});
