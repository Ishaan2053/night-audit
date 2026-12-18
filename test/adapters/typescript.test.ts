import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  MOCHA_VERSION,
  mutatePatterns,
  STRYKER_VERSION,
  strykerConfig,
  strykerPackages,
  TYPESCRIPT_VERSION,
} from "../../src/adapters/stryker.ts";
import type { RepoAdapter } from "../../src/adapters/types.ts";
import { createTypeScriptAdapter } from "../../src/adapters/typescript.ts";
import { FAST_CHECK_VERSION } from "../../src/adapters/fuzz.ts";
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

describe("Mocha", () => {
  const files = [{ path: "src/a.js", ranges: [{ start: 1, end: 2 }] }];
  const budget = { mutants: 80, timeoutMs: 20_000 };
  const file = (): string => join(repo.dir, "test/a.spec.js");
  const entry = (title: string, err: object = {}) => ({ title, fullTitle: `outer ${title}`, file: file(), err });

  it("reads passed, failed, skipped and retried tests and failed hooks", async () => {
    repo.addRunner("mocha");
    const failed = entry("b", { message: "expected 1", stack: "AssertionError: expected 1\n    at a.spec.js:3" });
    const hook = entry('"before each" hook for "e"', { message: "hook broke" });
    const report = {
      tests: [entry("a"), failed, entry("c"), entry("d", { message: "flaky" }), entry("d")],
      pending: [entry("c")],
      failures: [failed, entry("d", { message: "flaky" }), hook],
    };
    vi.stubEnv("FAKE_REPORT", JSON.stringify(report));
    vi.stubEnv("FAKE_EXIT", "2");
    const ref = (name: string) => ({ file: "test/a.spec.js", name: `outer ${name}` });
    await expect(open().runTests()).resolves.toEqual({
      passed: false,
      tests: [
        { ...ref("a"), status: "passed" },
        { ...ref("b"), status: "failed", failure: "AssertionError: expected 1\n    at a.spec.js:3" },
        { ...ref("c"), status: "skipped" },
        { ...ref("d"), status: "passed" },
        { ...ref('"before each" hook for "e"'), status: "failed", failure: "hook broke" },
      ],
    });
    const output: unknown = expect.stringMatching(/^output=.+tests\.json$/);
    expect(repo.calls()).toEqual([{ args: ["--reporter", "json", "--reporter-option", output] }]);
  });

  it("fails when a file does not load and there is no report", async () => {
    repo.addRunner("mocha");
    vi.stubEnv("FAKE_EXIT", "1");
    await expect(open().runTests()).rejects.toThrow("mocha failed (1): runner crashed");
    vi.stubEnv("FAKE_EXIT", "");
    vi.stubEnv("FAKE_REPORT", "{}");
    await expect(open().runTests()).rejects.toThrow("The Mocha report has no tests");
  });

  it("needs a bin entry", async () => {
    repo.addRunner("mocha");
    repo.write("node_modules/mocha/package.json", JSON.stringify({ version: "11.8.0" }));
    await expect(open().runTests()).rejects.toThrow("mocha has no bin entry");
  });

  it("runs Stryker once with all tests", async () => {
    repo.addRunner("mocha");
    repo.addStryker(STRYKER_VERSION);
    const { mutants } = await open().mutate(files, budget);
    expect(mutants.map(({ line }) => line)).toEqual([1, 2]);
    const config = repo.read("used-config.json");
    expect(config).toMatchObject({
      testRunner: "mocha",
      plugins: [join(repo.dir, "node_modules/@stryker-mutator/mocha-runner/dist/src/index.js")],
      mutate: ["src/a.js:1-2"],
    });
    for (const key of ["vitest", "jest", "allowEmpty"]) expect(config).not.toHaveProperty(key);
    expect(repo.strykerRuns()).toHaveLength(1);
  });

  it("does not run Stryker a second time without a report", async () => {
    repo.addRunner("mocha", "10.2.0");
    repo.addStryker(STRYKER_VERSION);
    vi.stubEnv("FAKE_STRYKER", "run-silent");
    await expect(open().mutate(files, budget)).rejects.toThrow("did not write a report");
    expect(repo.strykerRuns()).toHaveLength(1);
  });

  it("refuses Mocha 12 before starting Stryker", async () => {
    repo.addRunner("mocha", "12.0.0");
    repo.addStryker(STRYKER_VERSION);
    await expect(open().mutate(files, budget)).rejects.toThrow(
      `Mocha 12.0.0 is not supported by StrykerJS ${STRYKER_VERSION}; use 10 or 11`,
    );
    expect(existsSync(join(repo.dir, "used-config.json"))).toBe(false);
  });

  it("needs Mocha in the repository to mutate", async () => {
    repo.addRunner("mocha");
    repo.write("node_modules/mocha/package.json", "{}");
    await expect(open().mutate(files, budget)).rejects.toThrow("Mocha of an unknown version is not supported");
    repo.remove();
    repo = new NodeRepo();
    repo.write("package.json", JSON.stringify({ devDependencies: { mocha: "11" } }));
    await expect(open().mutate(files, budget)).rejects.toThrow("mocha is not installed");
  });

  it("asks for no related tests, even when told to", () => {
    const run = { runner: "mocha", tool: { bin: "bin", plugin: "plugin" }, workDir: "work", workers: 1 } as const;
    const config = strykerConfig(run, [], { related: true, timeoutMs: 1000 });
    for (const key of ["vitest", "jest", "allowEmpty"]) expect(config).not.toHaveProperty(key);
  });

  it("installs Mocha 11 next to the plugin", () => {
    expect(strykerPackages("mocha")).toEqual([
      `@stryker-mutator/core@${STRYKER_VERSION}`,
      `@stryker-mutator/mocha-runner@${STRYKER_VERSION}`,
      `typescript@${TYPESCRIPT_VERSION}`,
      `mocha@${MOCHA_VERSION}`,
    ]);
    expect(MOCHA_VERSION).toBe("11.8.0");
    expect(strykerPackages("vitest").join()).not.toContain("mocha");
  });

  it("gives a test command", () => {
    repo.addRunner("mocha");
    expect(open().testCommand("test/a.spec.js")).toBe("npm install && npx --no-install mocha test/a.spec.js");
  });
});

describe("node --test", () => {
  const files = [{ path: "src/a.js", ranges: [{ start: 1, end: 2 }] }];
  const budget = { mutants: 80, timeoutMs: 20_000 };
  const imports = 'import { describe, it } from "node:test";\nimport assert from "node:assert";\n';

  beforeEach(() => {
    repo.write("package.json", JSON.stringify({ type: "module", scripts: { test: "node --test" } }));
  });

  it("runs the test files with Node and reads every kind of result", async () => {
    repo.write(
      "test/a.test.mjs",
      `${imports}describe("outer", () => {\n  describe("inner", () => {\n    it("works", () => {});\n    it("fails", () => assert.equal(1, 2));\n  });\n  it.skip("skipped", () => {});\n});\n`,
    );
    repo.write("test/[id].test.mjs", `${imports}it("has a glob in its path", () => {});\n`);
    repo.write("test/broken.test.mjs", 'import "node:test";\nthrow new Error("cannot load");\n');
    repo.write("src/helper.mjs", 'import "node:test";\nthrow new Error("not a test path");\n');
    repo.write("test/README.md", "Uses node:test.\n");
    repo.write("test/plain.test.mjs", 'throw new Error("not a test of Node");\n');
    repo.write("node_modules/x/test/x.test.mjs", `${imports}it("is a dependency", () => assert.fail());\n`);
    repo.write(".cache/test/x.test.mjs", `${imports}it("is hidden", () => assert.fail());\n`);
    const { passed, tests } = await open().runTests();
    expect(passed).toBe(false);
    const assertion: unknown = expect.stringContaining("1 == 2");
    const anyText: unknown = expect.any(String);
    expect(tests).toEqual([
      { file: "test/[id].test.mjs", name: "has a glob in its path", status: "passed" },
      { file: "test/a.test.mjs", name: "outer inner works", status: "passed" },
      { file: "test/a.test.mjs", name: "outer inner fails", status: "failed", failure: assertion },
      { file: "test/a.test.mjs", name: "outer skipped", status: "skipped" },
      { file: "test/broken.test.mjs", name: "", status: "failed", failure: anyText },
    ]);
  });

  it("passes when every test passes", async () => {
    repo.write("src/a.test.js", `${imports}it("adds", () => assert.equal(1 + 1, 2));\n`);
    await expect(open().runTests()).resolves.toEqual({
      passed: true,
      tests: [{ file: "src/a.test.js", name: "adds", status: "passed" }],
    });
  });

  it("needs test files", async () => {
    repo.write("test/a.test.mjs", 'import { it } from "vitest";\n');
    await expect(open().runTests()).rejects.toThrow("No test files for node --test found");
    repo.addStryker(STRYKER_VERSION);
    const reason: unknown = expect.stringContaining("No test files for node --test found");
    await expect(open().mutate(files, budget)).resolves.toEqual({
      status: "unsupported",
      reason,
      mutants: [],
      skipped: [],
    });
    expect(existsSync(join(repo.dir, "used-config.json"))).toBe(false);
  });

  it("runs Stryker's TAP runner once on the test files", async () => {
    repo.write("test/a.test.mjs", `${imports}it("adds", () => {});\n`);
    repo.write("test/(b).test.mjs", `${imports}it("adds", () => {});\n`);
    repo.addStryker(STRYKER_VERSION);
    const { mutants } = await open().mutate(files, budget);
    expect(mutants.map(({ line }) => line)).toEqual([1, 2]);
    const config = repo.read("used-config.json");
    expect(config).toMatchObject({
      testRunner: "tap",
      plugins: [join(repo.dir, "node_modules/@stryker-mutator/tap-runner/dist/src/index.js")],
      mutate: ["src/a.js:1-2"],
      tap: { testFiles: ["test/[(]b[)].test.mjs", "test/a.test.mjs"] },
    });
    for (const key of ["vitest", "jest", "allowEmpty"]) expect(config).not.toHaveProperty(key);
    expect(config).not.toHaveProperty("tap.nodeArgs");
    expect(repo.strykerRuns()).toHaveLength(1);
  });

  it("asks for no related tests, even when told to", () => {
    const run = { runner: "node", tool: { bin: "bin", plugin: "plugin" }, workDir: "work", workers: 1 } as const;
    const config = strykerConfig(run, [], { related: true, timeoutMs: 1000 });
    expect(config).toMatchObject({ testRunner: "tap", tap: { testFiles: [] } });
    for (const key of ["vitest", "jest", "allowEmpty"]) expect(config).not.toHaveProperty(key);
  });

  it("installs the TAP runner", () => {
    expect(strykerPackages("node")).toEqual([
      `@stryker-mutator/core@${STRYKER_VERSION}`,
      "@stryker-mutator/tap-runner@10.1.1",
      `typescript@${TYPESCRIPT_VERSION}`,
    ]);
  });

  it("gives a test command without an exec prefix", () => {
    expect(open().testCommand("test/a.test.mjs")).toBe("npm install && node --test test/a.test.mjs");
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

  it.each([
    ["the test directory", ["test/x.test.ts"], "src/net/http.ts", "test/net/http.fuzz.test.ts"],
    ["the source directory without one", [], "src/net/http.mjs", "src/net/http.fuzz.test.mjs"],
    ["TypeScript for another extension", [], "src/view.vue", "src/view.fuzz.test.ts"],
  ])("fuzzFileFor uses %s", (_label, existing, source, expected) => {
    repo.addRunner("vitest");
    for (const path of existing) repo.write(path, "");
    const adapter = open();
    expect(adapter.fuzzFileFor(source)).toBe(expected);
    expect(adapter.isTestPath(expected)).toBe(true);
  });
});

describe("prepareFuzz", () => {
  it("finds fast-check next to the tool directory without installing it", async () => {
    repo.addRunner("vitest");
    repo.write("node_modules/fast-check/package.json", JSON.stringify({ version: FAST_CHECK_VERSION }));
    // Offline with an empty cache, any install would fail.
    vi.stubEnv("npm_config_offline", "true");
    vi.stubEnv("npm_config_cache", join(repo.dir, "empty-cache"));
    await expect(open().prepareFuzz()).resolves.toBe("fast-check");
    expect(existsSync(join(repo.dir, "empty-cache"))).toBe(false);
  });

  it("leaves nothing behind when fast-check cannot be installed", async () => {
    repo.addRunner("vitest");
    vi.stubEnv("npm_config_offline", "true");
    vi.stubEnv("npm_config_cache", join(repo.dir, "empty-cache"));
    await expect(open().prepareFuzz()).rejects.toThrow("npm install failed");
    expect(readdirSync(repo.dir).filter((name) => name.startsWith("installing-"))).toEqual([]);
  });
});
