import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { Git } from "../../src/git/command.ts";
import type { Beat } from "../../src/heartbeat/beats.ts";
import { buildReport } from "../../src/report/build.ts";
import { readReportContext, repositoryName, runLength } from "../../src/report/context.ts";

const dirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "na-context-"));
  dirs.push(dir);
  return join(dir, "shop");
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function beat(at: string, event: Beat["event"] = "beat"): Beat {
  return { at, pid: 1, event, doing: null, queue: 0, parked: 0 };
}

describe("repositoryName", () => {
  it.each([
    ["https://someone@github.com/acme/shop", "acme/shop"],
    ["https://github.com/acme/shop.git", "acme/shop"],
    ["git@github.com:acme/shop.git", "acme/shop"],
    ["ssh://git@gitlab.example.com:2222/group/sub/app.git", "sub/app"],
    ["https://gitlab.example.com/acme/shop/", "acme/shop"],
  ])("takes owner and name from %s", (url, name) => {
    expect(repositoryName(url, "/work/folder")).toBe(name);
  });

  it.each([[undefined], [""], ["/tmp/drill/origin.git"], ["https://example.com/"], ["https://example.com/a b/c"]])(
    "uses the folder's name for %s",
    (url) => {
      expect(repositoryName(url, "/work/folder/")).toBe("folder");
    },
  );
});

describe("runLength", () => {
  it("is the time from the first to the last beat, or undefined", () => {
    expect(runLength([beat("2026-12-20T20:00:00Z", "start"), beat("2026-12-21T04:00:00Z", "end")])).toBe(8 * 3_600_000);
    expect(runLength([beat("2026-12-20T20:00:00Z", "start")])).toBeUndefined();
    expect(runLength([])).toBeUndefined();
  });
});

describe("readReportContext", () => {
  it("reads origin and the heartbeat log of the night", async () => {
    const dir = tempDir();
    mkdirSync(join(dir, ".nightaudit"), { recursive: true });
    const lines = [beat("2026-12-18T20:00:00Z", "start"), beat("2026-12-18T21:30:00Z", "end")].map((each) => JSON.stringify(each));
    writeFileSync(join(dir, ".nightaudit", "run-2026-12-18.log"), `${lines.join("\n")}\n`);
    const git: Git = { dir, run: () => Promise.resolve("git@github.com:acme/shop.git\n") };
    expect(await readReportContext(git, "2026-12-18")).toEqual({ repository: "acme/shop", runMs: 90 * 60_000, restarts: [] });
  });

  it("finds the restarts after a kill, also of a run from an earlier night", async () => {
    const dir = tempDir();
    mkdirSync(join(dir, ".nightaudit"), { recursive: true });
    const log = (night: string, beats: Beat[]): void => {
      writeFileSync(join(dir, ".nightaudit", `run-${night}.log`), beats.map((each) => `${JSON.stringify(each)}\n`).join(""));
    };
    log("2026-12-17", [beat("2026-12-18T11:58:00Z", "start"), beat("2026-12-18T11:59:00Z")]);
    log("2026-12-18", [
      beat("2026-12-18T12:02:00Z", "start"),
      beat("2026-12-18T20:00:00Z"),
      beat("2026-12-18T20:03:00Z", "start"),
      beat("2026-12-18T21:00:00Z", "end"),
      beat("2026-12-18T22:00:00Z", "start"),
    ]);
    const git: Git = { dir, run: () => Promise.resolve("git@github.com:acme/shop.git\n") };
    expect((await readReportContext(git, "2026-12-18")).restarts).toEqual([
      { lastSign: "2026-12-18T11:59:00Z", startedAt: "2026-12-18T12:02:00Z" },
      { lastSign: "2026-12-18T20:00:00Z", startedAt: "2026-12-18T20:03:00Z" },
    ]);
  });

  it("uses the folder's name without origin and leaves out an unknown run", async () => {
    const git: Git = { dir: tempDir(), run: () => Promise.reject(new Error("no such remote")) };
    expect(await readReportContext(git, "2026-12-18")).toEqual({ repository: "shop", runMs: undefined, restarts: [] });
  });

  it("puts what it read into the report, never a secret", () => {
    const report = buildReport([], "2026-12-18", ["correct-horse-battery"], { repository: "acme/correct-horse-battery", runMs: 0 });
    expect(report.repository).toBe("acme/[redacted]");
    expect(report.runMs).toBeUndefined();
    expect(buildReport([], "2026-12-18").repository).toBeUndefined();
  });
});
