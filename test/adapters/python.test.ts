import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MUTMUT_VERSION } from "../../src/adapters/mutmut.ts";
import { createPythonAdapter } from "../../src/adapters/python.ts";
import type { RepoAdapter } from "../../src/adapters/types.ts";
import { PythonRepo } from "./python-repo.ts";

let repo: PythonRepo;
beforeEach(() => {
  repo = new PythonRepo();
  vi.stubEnv("FAKE_CALLS", repo.log);
});
afterEach(() => {
  vi.unstubAllEnvs();
  repo.remove();
});

function open(): RepoAdapter {
  if (!existsSync(join(repo.dir, "pyproject.toml"))) repo.write("pytest.ini", "");
  const options = { mutationWorkers: 3, secretEnv: ["MY_SECRET"], python: repo.python };
  const adapter = createPythonAdapter(options).detect(repo.dir);
  if (adapter === undefined) throw new Error("not detected");
  return adapter;
}

function outcome(name: string, status: string) {
  return { file: "tests/test_a.py", name, status, ...(status === "failed" ? { failure: "assert 1 == 2" } : {}) };
}

describe("detect", () => {
  it.each([
    ["pyproject.toml", "[tool.pytest.ini_options]\n"],
    ["pytest.ini", ""],
    ["tox.ini", "[pytest]\n"],
  ])("finds pytest in %s", (path, contents) => {
    const adapter = createPythonAdapter({ mutationWorkers: 1 });
    expect(adapter.detect(repo.dir)).toBeUndefined();
    repo.write(path, contents);
    expect(adapter.detect(repo.dir)).toBeDefined();
  });
});

describe("install", () => {
  it("creates the environment once and installs the project, its test extra and mutmut", async () => {
    repo.write("pyproject.toml", '[project]\nname = "x"\n[project.optional-dependencies]\ntest = ["pytest"]\n');
    await open().install();
    await open().install();
    const venv = join(repo.dir, ".nightaudit/venv");
    expect(repo.calls("venv").map(({ args }) => args)).toEqual([["-m", "venv", "--clear", venv]]);
    const pip = repo.calls("pip").map(({ args }) => args.slice(4));
    const once = [["--upgrade", "pip"], ["-e", ".[test]"], ["pytest", "pytest-cov"], [`mutmut==${MUTMUT_VERSION}`]];
    expect(pip).toEqual([...once, ...once]);
    expect(readFileSync(join(venv, ".gitignore"), "utf8")).toBe("*\n");
  });
});

describe("runTests", () => {
  it("reads the results and hides the secrets", async () => {
    repo.addVenv();
    vi.stubEnv("SONAR_TOKEN", "s");
    vi.stubEnv("MY_SECRET", "s");
    const tests = [outcome("test_a", "passed"), outcome("TestB test_c", "failed"), outcome("test_d", "skipped")];
    vi.stubEnv("FAKE_REPORT", JSON.stringify(tests));
    vi.stubEnv("FAKE_EXIT", "1");
    await expect(open().runTests()).resolves.toEqual({ passed: false, tests });
    const [call] = repo.calls("pytest");
    expect(call).toEqual({ tool: "pytest", args: expect.arrayContaining(["nightaudit_pytest_report"]) as unknown });
  });

  it("fails when pytest is missing, crashes or writes no usable report", async () => {
    await expect(open().runTests()).rejects.toThrow("environment is not installed");
    repo.addVenv();
    await expect(open().runTests()).rejects.toThrow("pytest did not write a report");
    vi.stubEnv("FAKE_REPORT", "{}");
    await expect(open().runTests()).rejects.toThrow("not a list");
    vi.stubEnv("FAKE_REPORT", JSON.stringify([outcome("test_a", "lost")]));
    await expect(open().runTests()).rejects.toThrow('Unknown test status in the pytest report: "lost"');
    vi.stubEnv("FAKE_REPORT", "null");
    vi.stubEnv("FAKE_EXIT", "4");
    await expect(open().runTests()).rejects.toThrow("pytest failed (4): pytest crashed");
  });
});

describe("baselineFlaky", () => {
  it("runs the suite twice and compares", async () => {
    repo.addVenv();
    vi.stubEnv("FAKE_REPORT", JSON.stringify([[outcome("test_a", "passed")], [outcome("test_a", "failed")]]));
    await expect(open().baselineFlaky()).resolves.toEqual({
      flaky: [{ file: "tests/test_a.py", name: "test_a" }],
      failing: [],
    });
    await expect(open().baselineFlaky(1)).rejects.toThrow(RangeError);
  });
});

describe("mutate", () => {
  const budget = { mutants: 80, timeoutMs: 20_000 };
  const files = [
    { path: "shop/cart.py", ranges: [{ start: 2, end: 3 }, { start: 8, end: 8 }] },
    { path: "tests/test_cart.py", ranges: [{ start: 1, end: 1 }] },
    { path: "README.md", ranges: [{ start: 1, end: 1 }] },
    { path: "shop/removed_lines.py", ranges: [] },
  ];
  const untested = "Stopping early, because we could not find any test case for any mutant.";

  beforeEach(() => {
    repo.addVenv();
    repo.write("shop/__init__.py", "");
    repo.write("shop/cart.py", "def add(a, b):\n    c = a + b\n    return c\n\n\ndef double(a):\n    b = a * 2\n    return b\n");
    repo.write("tests/test_cart.py", "");
    repo.write(".git", "gitdir: elsewhere");
    repo.write(".venv/pyvenv.cfg", "");
    repo.write("mutants/old.txt", "");
  });

  function settings(call: { pyproject?: string } | undefined): string[] {
    return (call?.pyproject ?? "").split("\n").filter((line) => /^(?:source_paths|only_mutate|process_isolation)/.test(line));
  }

  it("tests the mutants in the changed lines, in a copy of the repository", async () => {
    const { status, mutants, skipped } = await open().mutate(files, budget);
    expect(status).toBe("tested");
    expect(mutants.map(({ file, line, mutator }) => [file, line, mutator])).toEqual([
      ["shop/cart.py", 2, "shop.cart.x_add__mutmut_1"],
      ["shop/cart.py", 3, "shop.cart.x_add__mutmut_2"],
      ["shop/cart.py", 8, "shop.cart.x_double__mutmut_2"],
    ]);
    expect(skipped).toEqual([]);

    const [call, ...more] = repo.calls("mutmut");
    expect(more).toEqual([]);
    expect(call?.args.slice(1)).toEqual([
      "run",
      "--max-children",
      "3",
      "shop.cart.x_add__mutmut_*",
      "shop.cart.x_double__mutmut_2",
    ]);
    expect(call?.entries?.sort()).toEqual(["pyproject.toml", "pytest.ini", "shop", "tests"]);
    expect(settings(call)).toEqual([
      'source_paths = ["shop"]',
      'only_mutate = ["shop/cart.py"]',
      'process_isolation = "fork"',
    ]);
    expect(existsSync(join(repo.dir, "pyproject.toml"))).toBe(false);
  });

  it("stays within the budget", async () => {
    const { mutants, skipped } = await open().mutate(files, { ...budget, mutants: 1 });
    expect(mutants).toHaveLength(1);
    expect(skipped).toEqual([
      { file: "shop/cart.py", start: 3, end: 3, reason: "budget" },
      { file: "shop/cart.py", start: 8, end: 8, reason: "budget" },
    ]);
  });

  it("does not start mutmut when there is nothing to test", async () => {
    const nothing = { status: "tested", mutants: [], skipped: [] };
    await expect(open().mutate(files.slice(1), budget)).resolves.toEqual(nothing);
    const blank = [{ path: "shop/cart.py", ranges: [{ start: 4, end: 5 }] }];
    await expect(open().mutate(blank, budget)).resolves.toEqual(nothing);
    expect(repo.calls("mutmut")).toEqual([]);
  });

  it("tries the fork server when the clean run fails", async () => {
    vi.stubEnv("FAKE_MUTMUT", JSON.stringify(["Failed to run clean test"]));
    const { status, mutants } = await open().mutate(files, budget);
    expect([status, mutants.length]).toEqual(["tested", 3]);
    expect(repo.calls("mutmut").map((call) => settings(call).at(-1))).toEqual([
      'process_isolation = "fork"',
      'process_isolation = "forkserver"',
    ]);
  });

  it("mutates every file when no test runs the changed ones", async () => {
    vi.stubEnv("FAKE_MUTMUT", JSON.stringify([untested]));
    const { status } = await open().mutate(files, budget);
    expect(status).toBe("tested");
    expect(repo.calls("mutmut").map(settings)).toEqual([
      ['source_paths = ["shop"]', 'only_mutate = ["shop/cart.py"]', 'process_isolation = "fork"'],
      ['source_paths = ["shop"]', 'process_isolation = "fork"'],
    ]);
  });

  it("reports why mutmut cannot test the repository", async () => {
    vi.stubEnv("FAKE_MUTMUT", JSON.stringify([untested, untested, "Failed to run clean test"]));
    await expect(open().mutate(files, budget)).resolves.toEqual({
      status: "unsupported",
      reason:
        'mutmut failed, also with process_isolation = "forkserver": mutmut failed (1)\n| Running clean tests\nFailed to run clean test',
      mutants: [],
      skipped: [],
    });
    expect(repo.calls("mutmut")).toHaveLength(3);
  });

  it("does not support a file that Python cannot parse", async () => {
    repo.write("shop/cart.py", "def add(:\n");
    const reason: unknown = expect.stringContaining("SyntaxError");
    await expect(open().mutate(files, budget)).resolves.toMatchObject({ status: "unsupported", reason });
  });

  it("fails when the time is up, whichever step uses it, and does not try mutmut again", async () => {
    // mutmut never ends, so the deadline cannot be met however fast or slow the earlier steps are.
    vi.stubEnv("FAKE_MUTMUT", JSON.stringify(["hang", "hang", "hang"]));
    await expect(open().mutate(files, { ...budget, timeoutMs: 1500 })).rejects.toThrow("timed out");
    expect(repo.calls("mutmut").length).toBeLessThanOrEqual(1);
  });

  it("fails when the time is up before a step ends", async () => {
    // No program starts and ends within 1 ms, so the time is up in the first step.
    await expect(open().mutate(files, { ...budget, timeoutMs: 1 })).rejects.toThrow("timed out");
    expect(repo.calls("mutmut")).toEqual([]);
  });

  it.each([
    ["succeeds", []],
    ["fails", ["Failed to run clean test"]],
  ])("fails when mutmut %s after the time is up", async (_name, failures) => {
    vi.stubEnv("FAKE_MUTMUT", JSON.stringify(failures));
    // The clock of the adapter passes the deadline once mutmut has started, as if its timer fired late.
    const now = performance.now.bind(performance);
    const clock = vi.spyOn(performance, "now").mockImplementation(() => now() + (repo.calls("mutmut").length > 0 ? 1e9 : 0));
    try {
      await expect(open().mutate(files, budget)).rejects.toThrow("mutmut timed out after 20000 ms");
    } finally {
      clock.mockRestore();
    }
    expect(repo.calls("mutmut")).toHaveLength(1);
  });

  it("mutates modules in the root", async () => {
    for (const path of ["util.py", "setup.py", "conftest.py", "tools/run.py"]) repo.write(path, "def f():\n    return 1\n");
    repo.write("shop/__init__.py", "");
    const changed = ["tools/run.py", "setup.py"].map((path) => ({ path, ranges: [{ start: 1, end: 2 }] }));
    const { mutants } = await open().mutate(changed, budget);
    expect(mutants.map(({ mutator }) => mutator)).toEqual(["tools.run.x_f__mutmut_1"]);
    expect(settings(repo.calls("mutmut")[0])[0]).toBe('source_paths = ["shop","tools"]');
  });
});

describe("source paths", () => {
  it("are single modules when there is no package", async () => {
    repo.addVenv();
    for (const path of ["a.py", "b.py", "setup.py", "conftest.py", "test_a.py"]) repo.write(path, "def f():\n    return 1\n");
    await open().mutate([{ path: "b.py", ranges: [{ start: 2, end: 2 }] }], { mutants: 9, timeoutMs: 20_000 });
    expect(repo.calls("mutmut")[0]?.pyproject).toContain('source_paths = ["a.py","b.py"]');
  });
});

describe("test paths", () => {
  it.each([
    ["tests/a.py", true],
    ["test/data/x.json", true],
    ["src/shop/test_cart.py", true],
    ["src/shop/cart_test.py", true],
    ["src/shop/conftest.py", true],
    ["src/shop/tests/helpers.py", false],
    ["src/shop/cart.py", false],
    ["src/shop/latest.py", false],
    ["tests/../src/a.py", false],
    ["../tests/a.py", false],
    ["test_notes.md", false],
    ["pyproject.toml", false],
  ])("isTestPath(%s) is %s", (path, expected) => {
    expect(open().isTestPath(path)).toBe(expected);
  });

  it.each([
    ["the test directory for a new file", ["test/test_x.py"], "src/shop/net/http.py", "test/test_http.py"],
    ["tests without a test directory", [], "shop/http.py", "tests/test_http.py"],
    ["an existing file", ["tests/test_http.py"], "src/shop/net/http.py", "tests/test_http.py"],
    ["the closest directory", ["tests/test_http.py", "tests/net/test_http.py"], "src/shop/net/http.py", "tests/net/test_http.py"],
    ["an existing file next to the source", ["shop/http_test.py"], "shop/http.py", "shop/http_test.py"],
    ["the name of the package", [], "src/shop/__init__.py", "tests/test_shop.py"],
    ["a test file itself", [], "tests/test_a.py", "tests/test_a.py"],
  ])("testFileFor finds %s", (_label, existing, source, expected) => {
    for (const path of existing) repo.write(path, "");
    expect(open().testFileFor(source)).toBe(expected);
  });

  it.each([
    ["tests without a test directory", [], "src/shop/net/http.py", "tests/test_http_fuzz.py"],
    ["the test directory", ["test/test_x.py"], "shop/http.py", "test/test_http_fuzz.py"],
    ["the name of the package", [], "src/shop/__init__.py", "tests/test_shop_fuzz.py"],
  ])("fuzzFileFor uses %s", (_label, existing, source, expected) => {
    for (const path of existing) repo.write(path, "");
    const adapter = open();
    expect(adapter.fuzzFileFor(source)).toBe(expected);
    expect(adapter.isTestPath(expected)).toBe(true);
  });
});

describe("prepareFuzz", () => {
  it("installs Hypothesis into the environment once for two calls", async () => {
    repo.addVenv();
    const adapter = open();
    await expect(adapter.prepareFuzz()).resolves.toBe("hypothesis");
    await expect(adapter.prepareFuzz()).resolves.toBe("hypothesis");
    expect(repo.calls("pip").map(({ args }) => args)).toEqual([["-m", "pip", "install", "--no-input", "hypothesis>=6"]]);
  });

  it("needs the environment of install, and tries again after a failure", async () => {
    const adapter = open();
    await expect(adapter.prepareFuzz()).rejects.toThrow("not installed");
    repo.addVenv();
    await expect(adapter.prepareFuzz()).resolves.toBe("hypothesis");
    expect(repo.calls("pip")).toHaveLength(1);
  });
});
