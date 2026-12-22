import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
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
    return reportCommitter(fork.clone.git, { branch: "main", mainBranch: "main" }, files, MESSAGE);
  }

  function onBranch(...files: { path: string; content: string | Uint8Array }[]) {
    return reportCommitter(fork.clone.git, { branch: "audit/reports", mainBranch: "main" }, files, MESSAGE);
  }

  function onOrigin(...args: string[]): string {
    return fork.clone.run("--git-dir", fork.origin, ...args);
  }

  function branchSubjects(): string[] {
    return onOrigin("log", "--reverse", "--format=%s", "audit/reports").split("\n");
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

  it("creates a missing branch from the head of main, then adds to it, and leaves main alone", async () => {
    fork.pushToOrigin("b.txt", "two\n");
    const main = onOrigin("rev-parse", "main");
    const first = onBranch(TEXT);
    expect(await first.find()).toBeUndefined();
    const done = await first.commit();
    expect(onOrigin("rev-parse", "audit/reports^")).toBe(main);
    // As after a kill or a lost connection: the same report again.
    expect(await first.find()).toEqual(done);
    expect(await onBranch(TEXT).commit()).toEqual(done);
    // `main` moves on; the branch keeps its own history.
    fork.pushToOrigin("c.txt", "three\n");
    const moved = onOrigin("rev-parse", "main");
    const { commit } = await onBranch({ path: "reports/log.md", content: "# Log\n" }).commit();
    expect(onOrigin("rev-parse", "audit/reports", "audit/reports^").split("\n")).toEqual([commit, done.commit]);
    expect(branchSubjects()).toEqual(["base", "fork changes b.txt", MESSAGE, MESSAGE]);
    expect(onOrigin("rev-parse", "main")).toBe(moved);
  });

  it("creates the branch again after someone deleted it", async () => {
    await onBranch(TEXT).commit();
    onOrigin("update-ref", "-d", "refs/heads/audit/reports");
    expect(await onBranch(TEXT).find()).toBeUndefined();
    await onBranch(TEXT).commit();
    expect(branchSubjects()).toEqual(["base", MESSAGE]);
  });

  it("creates the branch also when main has the same report", async () => {
    await committer(TEXT).commit();
    await onBranch(TEXT).commit();
    expect(onOrigin("show", "audit/reports:reports/a.md")).toBe("# Report");
    expect(await onBranch(TEXT).find()).toBeDefined();
  });

  it.each([
    ["GH006: Protected branch update failed for refs/heads/main.", true],
    ["GH013: Repository rule violations found for refs/heads/main.", true],
    ["disk quota exceeded", false],
  ])("names report.branch when the push is refused with '%s': %s", async (reason, named) => {
    writeFileSync(join(fork.origin, "hooks", "pre-receive"), `#!/bin/sh\necho '${reason}' >&2\nexit 1\n`, { mode: 0o755 });
    const error: unknown = await committer(TEXT).commit().catch((problem: unknown) => problem);
    expect(error).toMatchObject({ name: "RemoteError", message: expect.stringContaining(reason) as string });
    expect((error as Error).message.includes("set report.branch in nightaudit.yml")).toBe(named);
  });

  it("refuses to start without a text file", () => {
    expect(() => committer()).toThrow("text file");
    expect(() => committer({ path: "reports/a.png", content: BYTES }, TEXT)).toThrow("text file");
  });
});
