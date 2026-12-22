import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parse } from "yaml";
import { main } from "../../src/cli/main.ts";
import { loadConfig } from "../../src/config/load.ts";
import { gitReader, initRepo, parseGitHubRemote, type GitReader } from "../../src/init/init.ts";

const FILES = ["nightaudit.yml", "sonar-project.properties", ".github/workflows/nightaudit.yml"];
const WORKFLOW = ".github/workflows/nightaudit.yml";

const git: GitReader = (args) =>
  args[0] === "remote" ? "git@github.com:Acme/shop.git" : args[0] === "symbolic-ref" ? "origin/trunk" : undefined;
const noGit: GitReader = () => undefined;

interface Workflow {
  on: { push: { branches: string[] }; pull_request: null };
  jobs: Record<string, { steps: { uses?: string; run?: string; with?: Record<string, unknown> }[] }>;
}

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "nightaudit-init-"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

function useFixture(name: string): void {
  cpSync(fileURLToPath(new URL(`../fixtures/${name}`, import.meta.url)), dir, { recursive: true });
}
function read(path: string): string {
  return readFileSync(join(dir, path), "utf8");
}
function workflow() {
  const parsed = parse(read(WORKFLOW)) as Workflow;
  const steps = parsed.jobs["test-and-scan"]?.steps ?? [];
  return { parsed, steps, runs: steps.flatMap((step) => step.run ?? []) };
}

describe("initRepo", () => {
  it("sets up the TypeScript fixture", () => {
    useFixture("ts-sample");
    const result = initRepo(dir, {}, git);
    expect(result).toMatchObject({ written: FILES, skipped: [], project: { testRunner: "vitest" } });
    expect(loadConfig(join(dir, "nightaudit.yml"), {}).config).toMatchObject({
      repo: "Acme/shop",
      mainBranch: "trunk",
      language: "typescript",
      merge: "tests-only",
      scope: { include: ["src/**"], exclude: [] },
      pullRequests: { labels: [], reviewers: [] },
      sonar: { organization: "acme", projectKey: "Acme_shop", minSeverity: "INFO", ignoreRules: [] },
      report: { branch: "trunk" },
      fuzz: { enabled: false, maxFunctions: 3, runsPerProperty: 1000, minutesPerCommit: 5 },
    });
    const config = read("nightaudit.yml");
    expect(config).toContain("review: true # a second agent reviews Tirion's change before the pull request; advises, never blocks\n");
    expect(config).toContain("\n  exclude: [] # globs of files to leave out");
    expect(config).toContain("\n  labels: [] # added to every pull request; they must exist");
    expect(config).toContain("\n  reviewers: [] # ");
    expect(config).toContain("\n  minSeverity: INFO # ");
    expect(config).toContain("\n  ignoreRules: [] # ");
    expect(config).toContain("\n  ciWaitMinutes: 30 # ");
    expect(config).toContain("\ntirion:\n  # model: ");
    writeFileSync(join(dir, "nightaudit.yml"), config.replace("  # model: ", "  model: "));
    expect(loadConfig(join(dir, "nightaudit.yml"), {}).config.tirion).toEqual({ model: "claude-opus-5-5" });
    expect(config).not.toMatch(/not used yet/i);
    const sonar = read("sonar-project.properties");
    expect(sonar).toContain("sonar.sources=src\n");
    expect(sonar).toContain("sonar.tests=src,test\n");
    expect(sonar).toContain("sonar.javascript.lcov.reportPaths=coverage/lcov.info");
    const { parsed, steps, runs } = workflow();
    expect(parsed.on.push.branches).toEqual(["trunk"]);
    expect(steps[0]?.with).toEqual({ "fetch-depth": 0 });
    expect(runs).toEqual(["npm install", expect.stringContaining("npx --no-install vitest run --coverage.enabled")]);
    expect(steps.at(-1)?.uses).toMatch(/^SonarSource\/sonarqube-scan-action@/);
  });

  it("sets up the Python fixture", () => {
    useFixture("py-sample");
    expect(initRepo(dir, { SONAR_ORGANIZATION: "acme-org" }, git).written).toEqual(FILES);
    expect(loadConfig(join(dir, "nightaudit.yml"), {}).config).toMatchObject({
      language: "python",
      sonar: { organization: "acme-org" },
    });
    expect(read("sonar-project.properties")).toContain("sonar.python.coverage.reportPaths=coverage.xml");
    expect(workflow().runs).toEqual([
      "python -m pip install --upgrade pip",
      'python -m pip install -e ".[tests]"',
      "python -m pip install pytest pytest-cov",
      "python -m pytest --cov=src --cov-report=term --cov-report=xml:coverage.xml",
    ]);
  });

  it("sets up a unittest-only project with pytest", () => {
    writeFileSync(join(dir, "setup.py"), "from setuptools import setup\nsetup()\n");
    mkdirSync(join(dir, "tests"));
    writeFileSync(join(dir, "tests/test_price.py"), "import unittest\n\nclass T(unittest.TestCase):\n    pass\n");
    expect(initRepo(dir, {}, git).project).toMatchObject({ language: "python", testRunner: "pytest" });
    expect(workflow().runs).toEqual([
      "python -m pip install --upgrade pip",
      "python -m pip install -e .",
      "python -m pip install pytest pytest-cov",
      expect.stringMatching(/^python -m pytest /),
    ]);
  });

  it("never overwrites existing files", () => {
    useFixture("ts-sample");
    mkdirSync(join(dir, ".github/workflows"), { recursive: true });
    for (const path of FILES) writeFileSync(join(dir, path), "mine");
    const result = initRepo(dir, {}, git);
    expect(result).toMatchObject({ written: [], notes: [] });
    expect(result.skipped).toEqual(FILES.map((path) => ({ path, reason: "already exists" })));
    for (const path of FILES) expect(read(path)).toBe("mine");
  });

  it("takes the SonarQube keys from an existing properties file", () => {
    useFixture("ts-sample");
    writeFileSync(
      join(dir, "sonar-project.properties"),
      "# sonar.projectKey=old\nsonar.organization = team\nsonar.projectKey=team_key\n",
    );
    initRepo(dir, { SONAR_ORGANIZATION: "other" }, git);
    expect(loadConfig(join(dir, "nightaudit.yml"), {}).config.sonar).toMatchObject({
      organization: "team",
      projectKey: "team_key",
    });
  });

  it("keeps a workflow that already scans, but not one that only tests", () => {
    useFixture("ts-sample");
    mkdirSync(join(dir, ".github/workflows"), { recursive: true });
    writeFileSync(join(dir, ".github/workflows/ci.yml"), "steps: [{ uses: SonarSource/sonarqube-scan-action@v9 }]");
    expect(initRepo(dir, {}, git).skipped).toEqual([
      { path: WORKFLOW, reason: "ci.yml already runs a SonarQube scan" },
    ]);
    writeFileSync(join(dir, ".github/workflows/ci.yml"), "steps: [{ run: npm test }]");
    expect(initRepo(dir, {}, git).written).toEqual([WORKFLOW]);
  });

  it("leaves placeholders that fail validation when there is no GitHub remote", () => {
    useFixture("ts-sample");
    expect(initRepo(dir, {}, noGit).notes.join()).toContain("<placeholders>");
    expect(() => loadConfig(join(dir, "nightaudit.yml"), {})).toThrow(/repo: .*\n.*sonar\.organization: .*\n.*sonar\.projectKey: /);
  });

  it("refuses to run below the repository root", () => {
    useFixture("ts-sample");
    execFileSync("git", ["init", "--quiet", dir], { timeout: 10_000 });
    expect(() => initRepo(join(dir, "src"), {})).toThrow("repository root");
  });

  it.each([
    ["pnpm-lock.yaml", { packageManager: "pnpm@12.0.0" }, ["pnpm install --frozen-lockfile"], "pnpm exec jest"],
    ["yarn.lock", {}, ["corepack enable", "yarn install --frozen-lockfile"], "yarn run jest"],
    ["yarn.lock", { packageManager: "yarn@4.0.0" }, ["corepack enable", "yarn install --immutable"], "yarn run jest"],
    ["package-lock.json", {}, ["npm ci"], "npx --no-install jest"],
    ["none.txt", { packageManager: "pnpm@12.0.0" }, ["pnpm install"], "pnpm exec jest"],
  ])("installs with %s and %j", (lockfile, manifest, installs, test) => {
    writeFileSync(join(dir, "package.json"), JSON.stringify({ ...manifest, devDependencies: { jest: "30" } }));
    writeFileSync(join(dir, lockfile), "");
    initRepo(dir, {}, git);
    const { runs } = workflow();
    expect(runs).toEqual([...installs, expect.stringContaining(`${test} --coverage`)]);
    expect(read("sonar-project.properties")).toContain("sonar.sources=.\n");
    expect(read("nightaudit.yml")).toContain('include: ["**"]');
  });

  it("adds the coverage provider and a pnpm version when the project has neither", () => {
    writeFileSync(join(dir, "package.json"), JSON.stringify({ devDependencies: { vitest: "5" } }));
    writeFileSync(join(dir, "pnpm-lock.yaml"), "");
    expect(initRepo(dir, {}, git).notes.join()).toContain("@vitest/coverage-v8");
    const { steps, runs } = workflow();
    expect(steps[1]?.with).toEqual({ version: "latest" });
    expect(runs[1]).toContain('pnpm add -D "@vitest/coverage-v8@$version"');
  });

  it("runs Mocha without coverage and says so", () => {
    writeFileSync(join(dir, "package.json"), JSON.stringify({ devDependencies: { mocha: "11" } }));
    writeFileSync(join(dir, "package-lock.json"), "{}");
    const result = initRepo(dir, {}, git);
    expect(result.project).toMatchObject({ testRunner: "mocha", hasCoverageProvider: false });
    const notes = result.notes.join("\n");
    expect(notes).toContain("without coverage");
    expect(notes).not.toContain("@vitest/coverage-v8");
    const { runs } = workflow();
    expect(runs).toEqual(["npm ci", "npx --no-install mocha"]);
    expect(read(WORKFLOW)).not.toContain("vitest");
  });

  it("runs node --test with its own coverage", () => {
    writeFileSync(join(dir, "package.json"), JSON.stringify({ scripts: { test: "node --test" } }));
    writeFileSync(join(dir, "package-lock.json"), "{}");
    const result = initRepo(dir, {}, git);
    expect(result.project).toMatchObject({ testRunner: "node" });
    expect(result.notes.join("\n")).not.toContain("coverage");
    const { runs } = workflow();
    expect(runs).toEqual([
      "npm ci",
      "mkdir -p coverage",
      "node --test --experimental-test-coverage --test-reporter=lcov --test-reporter-destination=coverage/lcov.info",
    ]);
    expect(read(WORKFLOW)).not.toContain("vitest");
  });
});

describe("parseGitHubRemote", () => {
  it.each([
    "https://github.com/acme/shop.js",
    "https://github.com/acme/shop.js.git",
    "https://user:secret@github.com/acme/shop.js/",
    "git@github.com:acme/shop.js.git",
    "ssh://git@github.com:22/acme/shop.js.git",
  ])("reads %s", (url) => {
    expect(parseGitHubRemote(url)).toEqual({ owner: "acme", name: "shop.js" });
  });

  it.each(["", "/srv/git/shop.git", "https://gitlab.com/acme/shop", "https://github.com.evil.test/acme/shop"])(
    "ignores %j",
    (url) => {
      expect(parseGitHubRemote(url)).toBeUndefined();
    },
  );
});

describe("nightaudit init", () => {
  async function runInit() {
    const out: string[] = [];
    const err: string[] = [];
    const output = { out: (line: string) => out.push(line), err: (line: string) => err.push(line) };
    const code = await main(["init"], output, { cwd: dir, env: {} });
    return { code, out: out.join("\n"), err: err.join("\n") };
  }

  it("prints what it wrote, then what it skipped", async () => {
    useFixture("ts-sample");
    execFileSync("git", ["init", "--quiet", dir], { timeout: 10_000 });
    execFileSync("git", ["remote", "add", "origin", "https://github.com/acme/shop.git"], { cwd: dir, timeout: 10_000 });
    expect(gitReader(dir)(["remote"])).toBe("origin");
    const first = await runInit();
    expect(first).toMatchObject({ code: 0, err: "" });
    expect(first.out).toContain("Detected typescript with vitest");
    for (const path of FILES) expect(first.out).toContain(`wrote    ${path}`);
    const second = await runInit();
    expect(second.code).toBe(0);
    for (const path of FILES) expect(second.out).toContain(`skipped  ${path} (already exists)`);
  });

  it("fails without writing anything when the project is not supported", async () => {
    expect(await runInit()).toMatchObject({ code: 1, out: "", err: expect.stringContaining("No supported project") as string });
    for (const path of FILES) expect(existsSync(join(dir, path))).toBe(false);
  });
});
