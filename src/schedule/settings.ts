import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { asRecord } from "../adapters/json.ts";
import type { ClockTime } from "./crontab.ts";

/** Relative to the audited repository. */
export const SETTINGS_FILE = ".nightaudit/schedule.json";

const HOUR_MS = 3_600_000;
/** The shortest time that `run --hours` takes. It finishes the commit in progress, then publishes. */
const MIN_HOURS = 0.001;

export interface ScheduleSettings {
  /** Local time, as `HH:MM`. */
  at: string;
  hours: number;
  /** The PATH at installation. cron has a short one, without pnpm or a Node of the user. */
  path: string;
}

export function parseAt(text: string): ClockTime {
  const [, hour, minute] = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(text) ?? [];
  if (hour === undefined || minute === undefined) throw new Error(`--at must be a time from 00:00 to 23:59, such as 23:00; got "${text}"`);
  return { hour: Number(hour), minute: Number(minute) };
}

export function saveSettings(repo: string, settings: ScheduleSettings): void {
  const file = join(repo, SETTINGS_FILE);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(`${file}.tmp`, `${JSON.stringify(settings, null, 2)}\n`);
  renameSync(`${file}.tmp`, file);
}

export function loadSettings(repo: string): ScheduleSettings | undefined {
  const file = join(repo, SETTINGS_FILE);
  if (!existsSync(file)) return undefined;
  const { at, hours, path } = asRecord(JSON.parse(readFileSync(file, "utf8")));
  if (typeof at !== "string" || typeof hours !== "number" || typeof path !== "string") {
    throw new Error(`${SETTINGS_FILE} is damaged; run 'nightaudit schedule install' again`);
  }
  return { at, hours, path };
}

export function removeSettings(repo: string): void {
  rmSync(join(repo, SETTINGS_FILE), { force: true });
}

function startOn(day: Date, offset: number, { hour, minute }: ClockTime): Date {
  return new Date(day.getFullYear(), day.getMonth(), day.getDate() + offset, hour, minute);
}

/** The latest start time that has passed. By the local clock, so it follows daylight saving time. */
export function lastStart(at: ClockTime, now: Date): Date {
  const today = startOn(now, 0, at);
  return today <= now ? today : startOn(now, -1, at);
}

export function nextStart(at: ClockTime, now: Date): Date {
  const today = startOn(now, 0, at);
  return today > now ? today : startOn(now, 1, at);
}

/** Hours until the end of the night that started at `start`. Zero or less when it is over. */
export function hoursLeft(start: Date, hours: number, now: Date): number {
  return hours - (now.getTime() - start.getTime()) / HOUR_MS;
}

/** The value for `run --hours`, so that a night that was interrupted still ends on time. */
export function hoursOption(left: number): string {
  return Math.max(MIN_HOURS, left).toFixed(3);
}
