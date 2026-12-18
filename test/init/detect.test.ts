import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { detectProject } from "../../src/init/detect.ts";

describe("detectProject", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "nightaudit-detect-"));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  function detect(files: Record<string, unknown>) {
    for (const [name, contents] of Object.entries(files)) {
      mkdirSync(dirname(join(dir, name)), { recursive: true });
      writeFileSync(join(dir, name), typeof contents === "string" ? contents : JSON.stringify(contents));
    }
    return detectProject(dir);
  }

  const jest = { devDependencies: { jest: "30" } };

  it.each([
    ["a dependency", { "package.json": { devDependencies: { vitest: "5" } } }, "vitest"],
    ["a config file", { "package.json": {}, "vitest.config.ts": "" }, "vitest"],
    ["a Jest dependency", { "package.json": jest }, "jest"],
    ["a Jest block", { "package.json": { jest: {} } }, "jest"],
    ["a Jest config file", { "package.json": {}, "jest.config.js": "" }, "jest"],
    [
      "the test script when both are installed",
      { "package.json": { scripts: { test: "jest --ci" }, devDependencies: { vitest: "5", jest: "30" } } },
      "jest",
    ],
    ["a Mocha dependency", { "package.json": { devDependencies: { mocha: "11" } } }, "mocha"],
    ["a .mocharc file", { "package.json": {}, ".mocharc.yml": "spec: test\n" }, "mocha"],
    ["the test script", { "package.json": { scripts: { test: "mocha 'test/**/*.js'" }, devDependencies: { vitest: "5" } } }, "mocha"],
    ["Vitest next to a Mocha dependency", { "package.json": { devDependencies: { mocha: "11", vitest: "5" } } }, "vitest"],
    ["Jest next to a .mocharc file", { "package.json": jest, ".mocharc.json": "{}" }, "jest"],
    ["node --test", { "package.json": { scripts: { test: "node --test" } } }, "node"],
    ["node with options", { "package.json": { scripts: { test: "tsc && node --test-reporter=spec --test test/" } } }, "node"],
    ["a Jest dependency next to node --test", { "package.json": { ...jest, scripts: { test: "node --test" } } }, "jest"],
  ])("finds the runner from %s", (_label, files, testRunner) => {
    expect(detect(files)).toMatchObject({ language: "typescript", testRunner });
  });

  it.each([
    [{}, { packageManager: "npm", hasLockfile: false, pinsPackageManager: false }],
    [{ "package-lock.json": "{}" }, { packageManager: "npm", hasLockfile: true }],
    [{ "pnpm-lock.yaml": "" }, { packageManager: "pnpm", hasLockfile: true }],
    [{ "yarn.lock": "" }, { packageManager: "yarn", yarnBerry: false }],
    [{ "yarn.lock": "", ".yarnrc.yml": "" }, { packageManager: "yarn", yarnBerry: true }],
    [
      { "package.json": { ...jest, packageManager: "yarn@4.9.0" }, "package-lock.json": "{}" },
      { packageManager: "yarn", yarnBerry: true, hasLockfile: false, pinsPackageManager: true },
    ],
  ])("finds the package manager from %j", (files, expected) => {
    expect(detect({ "package.json": jest, ...files })).toMatchObject(expected);
  });

  it.each([
    [{ "src/a.ts": "", "lib/b.ts": "", "test/a.ts": "" }, ["src"], ["test"]],
    [{ "lib/b.ts": "", "docs/x.md": "" }, ["lib"], []],
    [{ "index.js": "" }, ["."], []],
  ])("finds the directories in %j", (files, sourceDirs, testDirs) => {
    expect(detect({ "package.json": jest, ...files })).toMatchObject({ sourceDirs, testDirs });
  });

  it.each([
    ["pytest.ini", { "pytest.ini": "" }, ["pytest pytest-cov"]],
    ["conftest.py", { "tests/conftest.py": "" }, ["pytest pytest-cov"]],
    ["requirements", { "requirements-dev.txt": "pytest==9\n" }, ["-r requirements-dev.txt", "pytest pytest-cov"]],
    ["setup.py", { "setup.py": "tests_require=['pytest']" }, ["-e .", "pytest pytest-cov"]],
    ["tool settings alone", { "pyproject.toml": "[tool.pytest.ini_options]\nminversion = '8'\n" }, ["pytest pytest-cov"]],
    [
      "a dotted extra",
      { "pyproject.toml": '[project]\nname = "x"\noptional-dependencies.tests = [\n  "pytest",\n]\n' },
      ['-e ".[tests]"', "pytest pytest-cov"],
    ],
    [
      "a dependency group",
      { "pyproject.toml": '[project]\nname = "x"\n[dependency-groups]\ndev = ["pytest"]\n' },
      ["-e .", "--group dev", "pytest pytest-cov"],
    ],
  ])("finds pytest from %s", (_label, files, pipInstalls) => {
    expect(detect(files)).toMatchObject({ language: "python", testRunner: "pytest", pipInstalls });
  });

  it("uses top-level packages as Python sources", () => {
    const files = { "pytest.ini": "", "shop/__init__.py": "", "tests/__init__.py": "", "docs/conf.py": "" };
    expect(detect(files)).toMatchObject({ sourceDirs: ["shop"], testDirs: ["tests"] });
  });

  const testCase = "import unittest\n\nclass PriceTest(unittest.TestCase):\n    pass\n";

  it.each([
    ["setup.py and tests/test_price.py", { "setup.py": "", "tests/test_price.py": testCase }, ["-e .", "pytest pytest-cov"]],
    ["a *_test.py in the root", { "requirements.txt": "", "price_test.py": testCase }, ["-r requirements.txt", "pytest pytest-cov"]],
    ["a nested file under tests/", { "setup.cfg": "", "tests/unit/shop/test_cart.py": testCase }, ["pytest pytest-cov"]],
    ["test/ with a TestCase import", { "tox.ini": "", "test/test_a.py": "from unittest import TestCase\n" }, ["pytest pytest-cov"]],
  ])("finds unittest from %s", (_label, files, pipInstalls) => {
    expect(detect(files)).toMatchObject({ language: "python", testRunner: "pytest", pipInstalls });
  });

  it.each([
    ["unittest.mock only in the sources", { "setup.py": "", "shop/test_price.py": testCase, "shop/a.py": "import unittest.mock" }],
    ["only tests/tests.py", { "setup.py": "", "tests/tests.py": testCase, "tests/testfoo.py": testCase }],
    ["a Django TestCase", { "setup.py": "", "tests/test_a.py": "from django.test import TestCase\n" }],
    ["a dot directory", { "setup.py": "", "tests/.cache/test_a.py": testCase }],
  ])("does not find unittest from %s", (_label, files) => {
    expect(() => detect(files)).toThrow("(pytest or unittest)");
  });

  it("needs a marker file for unittest", () => {
    expect(() => detect({ "tests/test_price.py": testCase })).toThrow("No supported project");
  });

  it("does not follow a symlink to a directory", () => {
    const outside = mkdtempSync(join(tmpdir(), "nightaudit-outside-"));
    try {
      writeFileSync(join(outside, "test_price.py"), testCase);
      mkdirSync(join(dir, "tests"));
      symlinkSync(outside, join(dir, "tests", "linked"), "dir");
      symlinkSync(outside, join(dir, "test"), "dir");
      expect(() => detect({ "setup.py": "" })).toThrow("(pytest or unittest)");
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it("reads at most 300 test files", () => {
    const files: Record<string, string> = { "setup.py": "", "tests/test_zzz.py": testCase };
    for (let i = 0; i < 300; i++) files[`tests/test_${String(i).padStart(3, "0")}.py`] = "";
    expect(() => detect(files)).toThrow("(pytest or unittest)");
    rmSync(join(dir, "tests/test_000.py"));
    expect(detectProject(dir).language).toBe("python");
  });

  it("prefers TypeScript over unittest", () => {
    expect(detect({ "package.json": jest, "setup.py": "", "tests/test_a.py": testCase }).language).toBe("typescript");
  });

  it("prefers pytest when package.json has no test runner", () => {
    expect(detect({ "package.json": {}, "pytest.ini": "" }).language).toBe("python");
  });

  it.each([
    ["an empty directory", {}, "No supported project"],
    ["an unsupported Node runner", { "package.json": { devDependencies: { ava: "6" } } }, "(Vitest, Jest, Mocha or node --test)"],
    ["node --test with a loader", { "package.json": { scripts: { test: "node --import tsx --test" } } }, "node --test)"],
    ["node --test with -r", { "package.json": { scripts: { test: "node -r ts-node/register --test" } } }, "node --test)"],
    ["node --test with --loader=", { "package.json": { scripts: { test: "node --loader=tsx --test" } } }, "node --test)"],
    ["node without --test", { "package.json": { scripts: { test: "node --test-reporter=spec run.js" } } }, "node --test)"],
    ["Python without pytest", { "setup.py": "" }, "(pytest or unittest)"],
    ["a broken package.json", { "package.json": "{" }, "not valid JSON"],
  ])("rejects %s", (_label, files, message) => {
    expect(() => detect(files)).toThrow(message);
  });
});
