import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { cronLine, findEntry, withEntry, withoutEntry, type CronEntry } from "../../src/schedule/crontab.ts";

const entry: CronEntry = { repo: "/home/me/shop", at: { hour: 23, minute: 0 }, node: "/usr/bin/node", cli: "/opt/na/src/cli/index.ts" };
const OTHERS = "# my jobs\nMAILTO=me@example.com\n\n5 4 * * * backup --all # nightly\n";

describe("cronLine", () => {
  it("ticks every 15 minutes, with our tag at the end", () => {
    expect(cronLine(entry)).toBe(
      "0,15,30,45 * * * * cd '/home/me/shop' && { set -a; [ ! -f ~/.nightaudit.env ] || . ~/.nightaudit.env; set +a; " +
        "'/usr/bin/node' --disable-warning=ExperimentalWarning '/opt/na/src/cli/index.ts' schedule tick; } " +
        ">> .nightaudit/schedule.log 2>&1 # nightaudit",
    );
  });

  it.each([
    [10, "10,25,40,55"],
    [59, "14,29,44,59"],
  ])("has a tick at minute %i", (minute, expected) => {
    expect(cronLine({ ...entry, at: { hour: 1, minute } }).split(" ")[0]).toBe(expected);
  });

  it("refuses paths that cron cannot take", () => {
    expect(() => cronLine({ ...entry, repo: "/a\n* * * * * rm" })).toThrow("line break");
    expect(() => cronLine({ ...entry, repo: `/${"a".repeat(1000)}` })).toThrow("too long");
  });

  it("is a command that sh runs in the repository, with the secrets of the env file", () => {
    const home = mkdtempSync(join(tmpdir(), "nightaudit-cron-"));
    try {
      const repo = join(home, "100% it's mine");
      mkdirSync(join(repo, ".nightaudit"), { recursive: true });
      writeFileSync(join(home, ".nightaudit.env"), "SONAR_TOKEN=fake\n");
      const cli = join(home, "cli.mjs");
      writeFileSync(cli, "console.log(JSON.stringify([process.cwd(), process.env.SONAR_TOKEN, process.argv.slice(2)]))");
      const line = cronLine({ ...entry, repo, node: process.execPath, cli });
      expect(line).not.toMatch(/(?<!\\)%/);
      // cron removes the five time fields and the backslash before each %.
      const command = line.split(" ").slice(5).join(" ").replaceAll("\\%", "%");
      execFileSync("/bin/sh", ["-c", command], { env: { HOME: home }, timeout: 10_000 });
      const [cwd, token, args] = JSON.parse(readFileSync(join(repo, ".nightaudit/schedule.log"), "utf8")) as [string, string, string[]];
      expect(cwd.endsWith("100% it's mine")).toBe(true);
      expect([token, args]).toEqual(["fake", ["schedule", "tick"]]);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});

describe("withEntry and withoutEntry", () => {
  it("adds the entry after the lines of the user, and takes it away again", () => {
    const added = withEntry(OTHERS, entry);
    expect(added).toBe(`${OTHERS}${cronLine(entry)}\n`);
    expect(findEntry(added, entry.repo)).toBe(cronLine(entry));
    expect(withoutEntry(added, entry.repo)).toBe(OTHERS);
  });

  it("starts an empty crontab", () => {
    expect(withEntry("", entry)).toBe(`${cronLine(entry)}\n`);
    expect(withoutEntry(withEntry("", entry), entry.repo)).toBe("");
  });

  it("completes a last line without a line break", () => {
    expect(withEntry("1 1 * * * job", entry)).toBe(`1 1 * * * job\n${cronLine(entry)}\n`);
  });

  it("replaces the earlier entry of the same repository only", () => {
    const other = { ...entry, repo: "/home/me/shop2" };
    const later = { ...entry, at: { hour: 22, minute: 5 } };
    const text = withEntry(withEntry(withEntry(OTHERS, entry), other), later);
    expect(text).toBe(`${OTHERS}${cronLine(other)}\n${cronLine(later)}\n`);
  });

  it("leaves lines that only look like ours", () => {
    const lines = `# ${cronLine(entry)}\n0 1 * * * cd '/home/me/shop' && make\n0 2 * * * other # nightaudit\n`;
    expect(findEntry(lines, entry.repo)).toBeUndefined();
    expect(withoutEntry(lines, entry.repo)).toBe(lines);
  });
});
