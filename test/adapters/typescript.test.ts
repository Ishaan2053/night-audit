import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mutatePatterns, STRYKER_VERSION, strykerConfig } from "../../src/adapters/stryker.ts";
import type { RepoAdapter } from "../../src/adapters/types.ts";
import { createTypeScriptAdapter } from "../../src/adapters/typescript.ts";
import { NodeRepo } from "./node-repo.ts";

let repo: NodeRepo;
beforeEach(() => {
  repo = new NodeRepo();
});
afterEach(() => {
  vi.unstubAllEnvs();
  repo.remove();
});

function open(): RepoAdapter {
  const options = { mutationWorkers: 3, toolDir: join(repo.dir, "tools"), secretEnv: ["MY_SECRET"] };
  const adapter = createTypeScriptAdapter(options).detect(repo.dir);
  if (adapter === undefined) throw new Error("not detected");
  return adapter;
}

function report(tests: Record<string, string>, file = "test/a.test.ts", status = "passed") {
  const assertionResults = Object.entries(tests).map(([title, outcome]) => ({
    ancestorTitles: ["outer > inner"],
    title,
    status: outcome,
    failureMessages: outcome === "failed" ? ["expected 1"] : [],
  }));
  return { testResults: [{ name: join(repo.dir, file), status, message: "cannot load", assertionResults }] };
}

describe("detect", () => {
  it("ignores a repository without Vitest or Jest", () => {
    const adapter = createTypeScriptAdapter({ mutationWorkers: 1, toolDir: "unused" });
    expect(adapter.detect(repo.dir)).toBeUndefined();
    repo.write("package.json", "{}");
    expect(adapter.detect(repo.dir)).toBeUndefined();
  });
});

describe("install", () => {
  it("does not add a lockfile", async () => {
    // Without dependencies npm needs no network.
    repo.write("package.json", JSON.stringify({ jest: {} }));
    await open().install();
    expect(existsSync(join(repo.dir, "package-lock.json"))).toBe(false);
  });
});

describe("runTests", () => {
  it.each(["vitest", "jest"] as const)("reads the results of %s and hides the secrets", async (runner) => {
    repo.addRunner(runner);
    vi.stubEnv("SONAR_TOKEN", "s");
    vi.stubEnv("MY_SECRET", "s");
    vi.stubEnv("FAKE_REPORT", JSON.stringify(report({ a: "passed", b: "failed", c: "pending" })));
    vi.stubEnv("FAKE_EXIT", "1");
    await expect(open().runTests()).resolves.toEqual({
      passed: false,
      tests: [
        { file: "test/a.test.ts", name: "outer inner a", status: "passed" },
        { file: "test/a.test.ts", name: "outer inner b", status: "failed", failure: "expected 1" },
        { file: "test/a.test.ts", name: "outer inner c", status: "skipped" },
      ],
    });
    const args: unknown = expect.arrayContaining([expect.stringMatching(/^--outputFile=.+tests\.json$/)]);
    expect(repo.calls()).toEqual([{ args }]);
  });

  it("reports a file that did not load", async () => {
    repo.addRunner("vitest");
    vi.stubEnv("FAKE_REPORT", JSON.stringify(report({}, "test/b.test.ts", "failed")));
    const { tests } = await open().runTests();
    expect(tests).toEqual([{ file: "test/b.test.ts", name: "", status: "failed", failure: "cannot load" }]);
  });

  it("fails when the runner is missing, crashes or writes no usable report", async () => {
    repo.write("package.json", JSON.stringify({ devDependencies: { vitest: "1" } }));
    await expect(open().runTests()).rejects.toThrow("vitest is not installed");
    repo.addRunner("vitest");
    await expect(open().runTests()).rejects.toThrow("vitest did not write a report");
    vi.stubEnv("FAKE_EXIT", "2");
    await expect(open().runTests()).rejects.toThrow("vitest failed (2): runner crashed");
    vi.stubEnv("FAKE_REPORT", "{}");
    await expect(open().runTests()).rejects.toThrow("no testResults");
  });
});

describe("baselineFlaky", () => {
  it("runs the suite twice and compares", async () => {
    repo.addRunner("vitest");
    const runs = [report({ a: "passed", b: "passed" }), report({ a: "passed", b: "failed" })];
    vi.stubEnv("FAKE_REPORT", JSON.stringify(runs));
    await expect(open().baselineFlaky()).resolves.toEqual({
      flaky: [{ file: "test/a.test.ts", name: "outer inner b" }],
      failing: [],
    });
    expect(repo.calls()).toHaveLength(2);
  });

  it("rejects a single run", async () => {
    repo.addRunner("vitest");
    await expect(open().baselineFlaky(1)).rejects.toThrow(RangeError);
  });
});

describe("mutate", () => {
  const files = [
    { path: "src/a.ts", ranges: [{ start: 1, end: 2 }, { start: 8, end: 9 }] },
    { path: "src/a.test.ts", ranges: [{ start: 1, end: 1 }] },
    { path: "src/types.d.ts", ranges: [{ start: 1, end: 1 }] },
    { path: "README.md", ranges: [{ start: 1, end: 1 }] },
    { path: "src/removed-lines.ts", ranges: [] },
  ];
  const budget = { mutants: 80, timeoutMs: 20_000 };

  it("runs the repository's Stryker on the changed source lines", async () => {
    repo.addRunner("vitest");
    repo.addStryker(STRYKER_VERSION);
    const { mutants, skipped } = await open().mutate(files, budget);
    expect(mutants.map(({ file, line }) => [file, line])).toEqual([1, 2, 8, 9].map((line) => ["src/a.ts", line]));
    expect(skipped).toEqual([]);
    expect(repo.read("used-config.json")).toMatchObject({
      testRunner: "vitest",
      plugins: [join(repo.dir, "node_modules/@stryker-mutator/vitest-runner/dist/src/index.js")],
      reporters: ["json"],
      concurrency: 3,
      coverageAnalysis: "perTest",
      mutate: ["src/a.ts:1-2", "src/a.ts:8-9"],
      vitest: { related: true },
      allowEmpty: true,
      dryRunTimeoutMinutes: 5,
    });
    expect(repo.strykerRuns()).toHaveLength(1);
    expect(existsSync(join(repo.dir, "tools"))).toBe(false);
  });

  it("takes the limit of the first test run from the budget", async () => {
    repo.addRunner("vitest");
    repo.addStryker(STRYKER_VERSION);
    await open().mutate(files, { ...budget, timeoutMs: 25 * 60_000 });
    expect(repo.read("used-config.json")).toMatchObject({ dryRunTimeoutMinutes: 25 });
  });

  it.each([
    [20_000, 5],
    [25 * 60_000, 25],
  ])("configures related tests for Jest with a budget of %i ms", (timeoutMs, dryRunTimeoutMinutes) => {
    const run = { runner: "jest", tool: { bin: "bin", plugin: "plugin" }, workDir: "work", workers: 1 } as const;
    const related = strykerConfig(run, [], { related: true, timeoutMs });
    expect(related).toMatchObject({ jest: { enableFindRelatedTests: true }, allowEmpty: true, dryRunTimeoutMinutes });
    expect(related).not.toHaveProperty("vitest");
    const all = strykerConfig(run, [], { related: false, timeoutMs });
    expect(all).toMatchObject({ jest: { enableFindRelatedTests: false }, dryRunTimeoutMinutes });
    expect(all).not.toHaveProperty("allowEmpty");
  });

  it("runs all tests in the time that is left when no test is related", async () => {
    repo.addRunner("vitest");
    repo.addStryker(STRYKER_VERSION);
    vi.stubEnv("FAKE_STRYKER", "run-unrelated");
    // The first run takes longer than the 5 ms over 25 minutes, so the second limit is a minute lower.
    const { mutants, skipped } = await open().mutate(files, { mutants: 3, timeoutMs: 25 * 60_000 + 5 });
    expect(mutants.map(({ line }) => line)).toEqual([1, 2, 8]);
    expect(skipped).toEqual([{ file: "src/a.ts", start: 9, end: 9, reason: "budget" }]);
    const mutate = ["src/a.ts:1-2", "src/a.ts:8-8"];
    const runs = repo.strykerRuns();
    expect(runs).toMatchObject([
      { mutate, vitest: { related: true }, allowEmpty: true, dryRunTimeoutMinutes: 26 },
      { mutate, vitest: { related: false }, dryRunTimeoutMinutes: 25 },
    ]);
    expect(runs[1]).not.toHaveProperty("allowEmpty");
  });

  it.each([
    ["run-error", 1],
    ["run-silent", 2],
  ])("starts Stryker for %s this many times: %i", async (mode, runs) => {
    repo.addRunner("vitest");
    repo.addStryker(STRYKER_VERSION);
    vi.stubEnv("FAKE_STRYKER", mode);
    await expect(open().mutate(files, budget)).rejects.toThrow();
    expect(repo.strykerRuns()).toHaveLength(runs);
  });

  it("uses the tool directory when the repository has another major version", async () => {
    repo.addRunner("vitest");
    repo.addStryker("8.0.0");
    const tool = `tools/stryker-${STRYKER_VERSION}-vitest`;
    repo.addStryker(STRYKER_VERSION, tool);
    await open().mutate(files, budget);
    expect(repo.read("used-config.json")).toMatchObject({
      plugins: [join(repo.dir, tool, "node_modules/@stryker-mutator/vitest-runner/dist/src/index.js")],
    });
  });

  it("leaves nothing behind when Stryker cannot be installed", async () => {
    repo.addRunner("vitest");
    vi.stubEnv("npm_config_offline", "true");
    vi.stubEnv("npm_config_cache", join(repo.dir, "empty-cache"));
    await expect(open().mutate(files, budget)).rejects.toThrow("npm install failed");
    expect(readdirSync(join(repo.dir, "tools"))).toEqual([]);
  });

  it("stays within the budget", async () => {
    repo.addRunner("vitest");
    repo.addStryker(STRYKER_VERSION);
    const { mutants, skipped } = await open().mutate(files, { ...budget, mutants: 3 });
    expect(mutants).toHaveLength(3);
    expect(skipped).toEqual([{ file: "src/a.ts", start: 9, end: 9, reason: "budget" }]);
  });

  it("does not start Stryker when there is nothing to test", async () => {
    repo.addRunner("vitest");
    await expect(open().mutate(files.slice(1), budget)).resolves.toEqual({ status: "tested", mutants: [], skipped: [] });
    repo.addStryker(STRYKER_VERSION);
    const { mutants } = await open().mutate(files, { ...budget, mutants: 0 });
    expect(mutants).toEqual([]);
    expect(existsSync(join(repo.dir, "used-config.json"))).toBe(false);
  });

  it.each([
    ["serve-error", "could not list the mutants: bad config"],
    ["serve-exit", "could not list the mutants: it stopped (1) no such channel"],
    ["serve-garbage", "a message without a length"],
    ["run-error", "ERROR the initial test run failed"],
    ["run-silent", "did not write a report"],
  ])("explains a failure: %s", async (mode, message) => {
    repo.addRunner("vitest");
    repo.addStryker(STRYKER_VERSION);
    vi.stubEnv("FAKE_STRYKER", mode);
    await expect(open().mutate(files, budget)).rejects.toThrow(message);
  });

  it("escapes glob characters in paths", () => {
    expect(mutatePatterns([{ path: "src/[id]/(a).ts", ranges: [{ start: 1, end: 1 }] }])).toEqual([
      "src/[[]id[]]/[(]a[)].ts:1-1",
    ]);
  });
});

describe("test paths", () => {
  it.each([
    ["test/a.ts", true],
    ["tests/data/x.json", true],
    ["src/__tests__/a.ts", true],
    ["src/a.spec.tsx", true],
    ["src/a.ts", false],
    ["src/test/a.ts", false],
    ["test/../src/a.ts", false],
    ["../test/a.ts", false],
    ["latest/a.ts", false],
    ["a.test.ts.md", false],
    ["package.json", false],
  ])("isTestPath(%s) is %s", (path, expected) => {
    repo.addRunner("jest");
    expect(open().isTestPath(path)).toBe(expected);
  });

  it.each([
    ["the test directory for a new file", ["test/x.test.ts"], "src/net/http.ts", "test/net/http.test.ts"],
    ["the source directory without one", [], "src/net/http.tsx", "src/net/http.test.tsx"],
    ["an existing file in the test directory", ["test/http.spec.ts"], "src/net/http.ts", "test/http.spec.ts"],
    ["an existing file next to the source", ["test/x.test.ts", "src/a.test.ts"], "src/a.js", "src/a.test.ts"],
    ["an existing file in __tests__", ["src/__tests__/a.test.ts"], "src/a.ts", "src/__tests__/a.test.ts"],
    ["a test file itself", [], "src/a.test.ts", "src/a.test.ts"],
  ])("testFileFor finds %s", (_label, existing, source, expected) => {
    repo.addRunner("vitest");
    for (const path of existing) repo.write(path, "");
    expect(open().testFileFor(source)).toBe(expected);
  });
});
