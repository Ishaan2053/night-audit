import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { FileRanges, Mutant, RepoAdapter, TestCase } from "../../src/adapters/types.ts";
import { demoCacheDir, progressLine, runDemo, type DemoOverrides } from "../../src/cli/demo.ts";
import type { CliOptions } from "../../src/cli/parser.ts";
import { DEMO_NOTICE } from "../../src/demo/services.ts";
import { openGit } from "../../src/git/command.ts";
import type { DemoInstaller } from "../../src/demo/tools.ts";

let root: string;

beforeEach(() => {
  root = mkdtempSync(join(realpathSync(tmpdir()), "nightaudit-demo-cli-"));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

/** What a test file in the repository contains, or an empty text. */
function read(repo: string, path: string): string {
  return existsSync(join(repo, path)) ? readFileSync(join(repo, path), "utf8") : "";
}

/** Shipping's mutant dies with Tirion's test; pages' test fails on the current code. */
function fakeAdapter(repo: string): RepoAdapter {
  const testFileFor = (source: string): string => source.replace(/^src\/(.*)\.ts$/, "test/$1.test.ts");
  const isKilled = (file: string): boolean => file === "src/shipping.ts" && read(repo, "test/shipping.test.ts").includes("shipsFree(50)");
  const tests = (): TestCase[] => {
    const isPagesBroken = read(repo, "test/pages.test.ts").includes("pageCount(20, 10)");
    return [
      { file: "test/price.test.ts", name: "works", status: "passed" },
      { file: "test/shipping.test.ts", name: "works", status: "passed" },
      { file: "test/pages.test.ts", name: "works", status: "passed" },
      ...(isPagesBroken ? [{ file: "test/pages.test.ts", name: "20 items fill 2 pages of 10", status: "failed" as const }] : []),
    ];
  };
  const mutants = (files: readonly FileRanges[]): Mutant[] =>
    files.map(({ path, ranges }) => ({
      file: path,
      line: ranges[0]?.start ?? 1,
      mutator: "EqualityOperator",
      status: isKilled(path) ? "killed" : "survived",
      replacement: "false",
      killedBy: [],
    }));
  return {
    install: () => Promise.resolve(),
    runTests: () => {
      const run = tests();
      return Promise.resolve({ passed: run.every(({ status }) => status === "passed"), tests: run });
    },
    baselineFlaky: () => Promise.resolve({ flaky: [], failing: [] }),
    mutate: (files) => Promise.resolve({ status: "tested", mutants: mutants(files), skipped: [] }),
    isTestPath: (path) => path.startsWith("test/"),
    testFileFor,
    prepareFuzz: () => Promise.resolve("fast-check"),
    fuzzFileFor: (source) => source.replace(/^src\/(.*)\.ts$/, "test/$1.fuzz.test.ts"),
    testCommand: (file) => `npx vitest run ${file}`,
  };
}

function fakeInstall(calls: string[]): DemoInstaller {
  return (_program, _args, cwd) => {
    calls.push(cwd);
    mkdirSync(join(cwd, "node_modules"));
    return Promise.resolve();
  };
}

async function demo(options: CliOptions, overrides: DemoOverrides = {}) {
  const out: string[] = [];
  const err: string[] = [];
  const installs: string[] = [];
  const code = await runDemo(
    root,
    { XDG_CACHE_HOME: join(root, "cache") },
    options,
    { out: (line) => out.push(line), err: (line) => err.push(line) },
    { install: fakeInstall(installs), adapters: { detect: fakeAdapter }, ...overrides },
  );
  return { code, out: out.join("\n"), err: err.join("\n"), installs };
}

describe("runDemo", () => {
  it("audits the sample: one merged pull request, one suspected bug, one parked commit", { timeout: 60_000 }, async () => {
    const opened: string[] = [];
    const dir = join(root, "demo");
    const { code, out, err, installs } = await demo({ dir, open: true }, { open: (path) => Promise.resolve(void opened.push(path)) });
    expect(err).toBe("");
    expect(code).toBe(0);
    expect(installs).toHaveLength(1);
    expect(out).toContain(DEMO_NOTICE);
    expect(out).toContain("about 130 MB");
    expect(out).toContain("Audited 2 commits: 1 pull request merged, 1 suspected bug, 1 commit parked.");
    expect(out).not.toMatch(/https?:\/\//);
    const page = /^Report: (.*)$/m.exec(out)?.[1] ?? "";
    expect(page.startsWith(join(dir, "clone", "reports"))).toBe(true);
    expect(existsSync(page)).toBe(true);
    expect(opened).toEqual([page]);
    // The Markdown report is committed to main, not written to the checkout.
    const markdown = await openGit(join(dir, "origin.git")).run(["show", `main:reports/${basename(page, ".html")}.md`]);
    for (const text of [readFileSync(page, "utf8"), markdown]) {
      expect(text).toContain("Demo.");
      expect(text).toContain("are canned");
      expect(text).not.toContain("github.com");
    }
  });

  it("downloads nothing the second time and opens nothing without --open", { timeout: 60_000 }, async () => {
    const cache = join(root, "cache");
    await demo({ dir: join(root, "first") });
    const opened: string[] = [];
    const second = await demo({ dir: join(root, "second") }, { open: (path) => Promise.resolve(void opened.push(path)) });
    expect(second.code).toBe(0);
    expect(second.installs).toEqual([]);
    expect(second.out).not.toContain("130 MB");
    expect(opened).toEqual([]);
    expect(existsSync(cache)).toBe(true);
  });

  it("refuses a --dir that is not empty", async () => {
    const dir = join(root, "full");
    mkdirSync(dir);
    writeFileSync(join(dir, "file"), "");
    const { code, err, installs } = await demo({ dir });
    expect(code).toBe(2);
    expect(err).toContain("--dir must be missing or an empty directory");
    expect(installs).toEqual([]);
  });

  it("stops when the tools cannot be installed, and points to the drill", async () => {
    const install: DemoInstaller = () => Promise.reject(new Error("no network"));
    const dir = join(root, "demo");
    const { code, err } = await demo({ dir }, { install });
    expect(code).toBe(1);
    expect(err).toContain("no network");
    expect(err).toContain("nightaudit drill");
    expect(existsSync(join(dir, "clone"))).toBe(false);
  });

  it("only notes that the report could not be opened", { timeout: 60_000 }, async () => {
    const { code, out } = await demo({ open: true, dir: join(root, "demo") }, { open: () => Promise.reject(new Error("no display")) });
    expect(code).toBe(0);
    expect(out).toContain("could not open the report (no display)");
  });
});

describe("demoCacheDir", () => {
  it("uses XDG_CACHE_HOME, or ~/.cache", () => {
    expect(demoCacheDir({ XDG_CACHE_HOME: "/cache" })).toBe("/cache/nightaudit");
    expect(demoCacheDir({})).toMatch(/\.cache\/nightaudit$/);
  });
});

describe("progressLine", () => {
  it("shows the stages and drops the rest of the log", () => {
    expect(progressLine("2026-12-18T01:00:00.000Z abcdef1 mutator: started")).toBe("  abcdef1 mutator");
    expect(progressLine("2026-12-18T01:00:00.000Z abcdef1 gatekeeper: parked (suspected bug)")).toBe("  abcdef1 gatekeeper: parked (suspected bug)");
    expect(progressLine("2026-12-18T01:00:00.000Z abcdef1 gatekeeper: parked (https://example.com/demo/pull/2: suspected bug)")).toBe(
      "  abcdef1 gatekeeper: parked (canned pull request #2: suspected bug)",
    );
    expect(progressLine("2026-12-18T01:00:00.000Z abcdef1 fixer: parked (see https://example.com/x)")).toBe("  abcdef1 fixer: parked (see (canned link))");
    expect(progressLine("2026-12-18T01:00:00.000Z abcdef1 mutator: done")).toBeUndefined();
    expect(progressLine("2026-12-18T01:00:00.000Z https://example.com/demo/pull/1: merge (ok)")).toBeUndefined();
  });
});
