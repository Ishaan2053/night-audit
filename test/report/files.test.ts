import { execFileSync } from "node:child_process";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { findGit } from "../../src/git/executable.ts";
import { isReportPath, reportCommitter, reportPath } from "../../src/report/files.ts";
import { TempFork } from "../replay/fork.ts";
import { NIGHT } from "./night-ledger.ts";

describe("report paths", () => {
  it("are in the configured directory", () => {
    expect(reportPath("./docs/reports/", NIGHT, "md")).toBe("docs/reports/2026-12-18.md");
    expect(reportPath("reports", NIGHT, "png")).toBe("reports/2026-12-18.png");
  });

  it.each([
    ["reports/2026-12-18.md", true],
    ["reports/2026-12-18.html", true],
    ["reports/2026-12-18.png", true],
    ["reports/runlog-2026-12-18.md", true],
    ["reports/notes.md", false],
    ["reports/2026-12-18.txt", false],
    ["reports/2026-12-18", false],
    ["reports/2026-13-40.md", false],
    ["reports/x2026-12-18.md", false],
    ["reports/runlog-2026-13-40.md", false],
    ["reports/runlog-2026-12-18.html", false],
    ["src/2026-12-18.md", false],
    ["src/runlog-2026-12-18.md", false],
    ["reports/x/2026-12-18.md", false],
    ["2026-12-18.md", false],
  ])("recognise %s: %s", (path, expected) => {
    expect(isReportPath("./reports/", path)).toBe(expected);
  });
});

describe("reportCommitter", () => {
  const MESSAGE = "docs: a report";
  const TEXT = { path: "reports/a.md", content: "# Report\n" };
  // Not valid UTF-8, and with both kinds of line ends.
  const BYTES = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0xff, 0xfe]);

  let fork: TempFork;
  beforeEach(() => {
    fork = new TempFork();
  });
  afterEach(() => {
    fork.remove();
  });

  function committer(...files: { path: string; content: string | Uint8Array }[]) {
    return reportCommitter(fork.clone.git, "main", files, MESSAGE);
  }

  it("makes one commit with all files, and leaves binary content unchanged", async () => {
    const { commit } = await committer(TEXT, { path: "reports/a.png", content: BYTES }).commit();
    expect(fork.subjects()).toEqual(["base", MESSAGE]);
    expect(fork.clone.run("--git-dir", fork.origin, "rev-parse", "main")).toBe(commit);
    const args = ["--git-dir", fork.origin, "show", "main:reports/a.png"];
    expect(execFileSync(findGit(), args, { timeout: 10_000 }).equals(BYTES)).toBe(true);
  });

  it("finds a commit by its first file only", async () => {
    const first = committer(TEXT, { path: "reports/a.png", content: BYTES });
    expect(await first.find()).toBeUndefined();
    const done = await first.commit();
    const other = committer(TEXT, { path: "reports/a.png", content: Uint8Array.of(1) });
    expect(await other.find()).toEqual(done);
    expect(await other.commit()).toEqual(done);
    expect(await committer({ ...TEXT, content: "# New\n" }).find()).toBeUndefined();
    expect(fork.subjects()).toHaveLength(2);
  });

  it("refuses to start without a text file", () => {
    expect(() => committer()).toThrow("text file");
    expect(() => committer({ path: "reports/a.png", content: BYTES }, TEXT)).toThrow("text file");
  });
});
