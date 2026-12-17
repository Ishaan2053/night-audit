import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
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

  it("prefers pytest when package.json has no test runner", () => {
    expect(detect({ "package.json": {}, "pytest.ini": "" }).language).toBe("python");
  });

  it.each([
    ["an empty directory", {}, "No supported project"],
    ["an unsupported Node runner", { "package.json": { devDependencies: { mocha: "11" } } }, "Vitest or Jest"],
    ["Python without pytest", { "setup.py": "" }, "pytest"],
    ["a broken package.json", { "package.json": "{" }, "not valid JSON"],
  ])("rejects %s", (_label, files, message) => {
    expect(() => detect(files)).toThrow(message);
  });
});
