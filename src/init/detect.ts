import { existsSync, readdirSync, readFileSync, type Dirent } from "node:fs";
import { join } from "node:path";

export type PackageManager = "pnpm" | "yarn" | "npm";

interface ProjectLayout {
  /** Top-level source directories, or `["."]` when the code is in the root. */
  sourceDirs: string[];
  testDirs: string[];
}

export interface NodeProject extends ProjectLayout {
  language: "typescript";
  testRunner: "vitest" | "jest" | "mocha" | "node";
  packageManager: PackageManager;
  /** package.json names the package manager version. */
  pinsPackageManager: boolean;
  hasLockfile: boolean;
  /** Yarn 2 or newer, which has different install flags. */
  yarnBerry: boolean;
  hasCoverageProvider: boolean;
}

export interface PythonProject extends ProjectLayout {
  language: "python";
  testRunner: "pytest";
  /** Arguments for `pip install`, one entry per call. */
  pipInstalls: string[];
}

export type DetectedProject = NodeProject | PythonProject;

export class DetectionError extends Error {
  override readonly name = "DetectionError";
}

const TEST_DIRS = ["test", "tests", "__tests__", "spec"];
const LOCKFILES: readonly (readonly [string, PackageManager])[] = [
  ["pnpm-lock.yaml", "pnpm"],
  ["yarn.lock", "yarn"],
  ["package-lock.json", "npm"],
  ["npm-shrinkwrap.json", "npm"],
];
const PYTHON_MARKERS = ["pyproject.toml", "setup.py", "setup.cfg", "pytest.ini", "tox.ini", "requirements.txt"];
const REQUIREMENTS = [
  "requirements.txt",
  "requirements-dev.txt",
  "requirements-test.txt",
  "dev-requirements.txt",
  "test-requirements.txt",
];
const TEST_EXTRAS = ["test", "tests", "testing", "dev"];
const UNITTEST_DIRS = ["test", "tests"];
const MAX_UNITTEST_FILES = 300;

function readIfPresent(dir: string, name: string): string {
  const path = join(dir, name);
  return existsSync(path) ? readFileSync(path, "utf8") : "";
}

/** Top-level directories whose names are safe to place in a workflow command. */
function listDirs(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && /^\w[\w.-]*$/.test(entry.name))
    .map((entry) => entry.name)
    .sort((a, b) => a.localeCompare(b));
}

function layout(dir: string, findSources: (dirs: string[]) => string[]): ProjectLayout {
  const dirs = listDirs(dir);
  const testDirs = dirs.filter((name) => TEST_DIRS.includes(name));
  const sources = dirs.includes("src") ? ["src"] : findSources(dirs.filter((name) => !testDirs.includes(name)));
  return { sourceDirs: sources.length > 0 ? sources : ["."], testDirs };
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
}

function readPackageJson(dir: string): Record<string, unknown> {
  try {
    return asRecord(JSON.parse(readFileSync(join(dir, "package.json"), "utf8")));
  } catch (error) {
    throw new DetectionError("package.json is not valid JSON", { cause: error });
  }
}

function detectNodeRunner(
  dir: string,
  manifest: Record<string, unknown>,
  dependencies: Record<string, unknown>,
): NodeProject["testRunner"] | undefined {
  const script = asRecord(manifest["scripts"])["test"];
  const named = typeof script === "string" ? /\b(vitest|jest|mocha)\b/.exec(script)?.[1] : undefined;
  if (named === "vitest" || named === "jest" || named === "mocha") return named;
  const files = readdirSync(dir);
  if ("vitest" in dependencies || files.some((name) => name.startsWith("vitest.config."))) return "vitest";
  const hasJest = "jest" in dependencies || "jest" in manifest || files.some((name) => name.startsWith("jest.config."));
  if (hasJest) return "jest";
  const hasMocha = "mocha" in dependencies || files.some((name) => name.startsWith(".mocharc."));
  if (hasMocha) return "mocha";
  return typeof script === "string" && runsNodeTest(script) ? "node" : undefined;
}

const NODE_TEST = /\bnode\b.*\s--test(?![\w-])/;
/** Options that load code before the tests, such as a TypeScript loader, which StrykerJS would leave out. */
const PRELOAD = /(?:^|\s)(?:--import|--require|-r|--loader|--experimental-loader)(?:[\s=]|$)/;

/** The test script runs Node's own test runner, with nothing loaded before it. */
export function runsNodeTest(script: string): boolean {
  return NODE_TEST.test(script) && !PRELOAD.test(script);
}

function detectPackageManager(dir: string, manifest: Record<string, unknown>) {
  const field = manifest["packageManager"];
  const pinned = typeof field === "string" ? /^(pnpm|yarn|npm)@(\d+)/.exec(field) : null;
  const lock = LOCKFILES.find(([file]) => existsSync(join(dir, file)));
  const packageManager = (pinned?.[1] as PackageManager | undefined) ?? lock?.[1] ?? "npm";
  return {
    packageManager,
    pinsPackageManager: pinned !== null,
    hasLockfile: LOCKFILES.some(([file, manager]) => manager === packageManager && existsSync(join(dir, file))),
    yarnBerry: packageManager === "yarn" && (Number(pinned?.[2] ?? 1) > 1 || existsSync(join(dir, ".yarnrc.yml"))),
  };
}

/** The Node project at `dir`, or undefined when there is none with a supported test runner. */
export function detectNode(dir: string): NodeProject | undefined {
  if (!existsSync(join(dir, "package.json"))) return undefined;
  const manifest = readPackageJson(dir);
  const dependencies = { ...asRecord(manifest["dependencies"]), ...asRecord(manifest["devDependencies"]) };
  const testRunner = detectNodeRunner(dir, manifest, dependencies);
  if (testRunner === undefined) return undefined;
  return {
    language: "typescript",
    testRunner,
    ...detectPackageManager(dir, manifest),
    hasCoverageProvider:
      testRunner === "jest" || "@vitest/coverage-v8" in dependencies || "@vitest/coverage-istanbul" in dependencies,
    ...layout(dir, (dirs) => dirs.filter((name) => name === "lib")),
  };
}

/**
 * Dotted paths of the keys in a TOML file. Reads one line at a time, which is enough to
 * see which tables and keys exist without a TOML dependency.
 */
function tomlKeys(toml: string): string[] {
  const keys: string[] = [];
  let table = "";
  for (const line of toml.split("\n").map((raw) => raw.trim())) {
    const header = /^\[([\w.-]+)\]/.exec(line)?.[1];
    if (header !== undefined) table = `${header}.`;
    const key = /^([\w.-]+)\s*=/.exec(line)?.[1];
    if (key !== undefined) keys.push(`${table}${key}`);
  }
  return keys;
}

function findPipInstalls(dir: string): string[] {
  const keys = tomlKeys(readIfPresent(dir, "pyproject.toml"));
  const installs = REQUIREMENTS.filter((name) => existsSync(join(dir, name))).map((name) => `-r ${name}`);
  const isPackage =
    existsSync(join(dir, "setup.py")) ||
    keys.some((key) => key.startsWith("project.") || key.startsWith("build-system."));
  if (isPackage) {
    const extra = TEST_EXTRAS.find((name) => keys.includes(`project.optional-dependencies.${name}`));
    installs.push(extra === undefined ? "-e ." : `-e ".[${extra}]"`);
  }
  const group = TEST_EXTRAS.find((name) => keys.includes(`dependency-groups.${name}`));
  if (group !== undefined) installs.push(`--group ${group}`);
  return [...installs, "pytest pytest-cov"];
}

function usesPytest(dir: string): boolean {
  return (
    existsSync(join(dir, "pytest.ini")) ||
    [...TEST_DIRS, "."].some((name) => existsSync(join(dir, name, "conftest.py"))) ||
    [...PYTHON_MARKERS, ...REQUIREMENTS].some((name) => /\bpytest\b/.test(readIfPresent(dir, name)))
  );
}

/** Names that pytest collects by default. */
const isPytestFileName = (name: string): boolean => /^test_.*\.py$/.test(name) || /^.+_test\.py$/.test(name);

function entriesOf(dir: string): Dirent[] {
  try {
    return readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
  } catch {
    return [];
  }
}

/**
 * Paths of the test files pytest collects by default: in the root, and anywhere under `test/` or
 * `tests/`. Symlinks and directories that start with a dot are skipped.
 */
function* pytestFiles(dir: string, recurse: boolean): Generator<string> {
  for (const entry of entriesOf(dir)) {
    if (entry.name.startsWith(".")) continue;
    const path = join(dir, entry.name);
    if (entry.isFile() && isPytestFileName(entry.name)) yield path;
    else if (entry.isDirectory() && (recurse || UNITTEST_DIRS.includes(entry.name))) yield* pytestFiles(path, true);
  }
}

function readOrEmpty(path: string): string {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return "";
  }
}

/** A marker file and a test file that pytest would collect with a `unittest.TestCase`. */
function usesUnittest(dir: string): boolean {
  if (!PYTHON_MARKERS.some((name) => existsSync(join(dir, name)))) return false;
  let read = 0;
  for (const path of pytestFiles(dir, false)) {
    if (read++ >= MAX_UNITTEST_FILES) return false;
    const text = readOrEmpty(path);
    if (/\bunittest\b/.test(text) && /\bTestCase\b/.test(text)) return true;
  }
  return false;
}

/**
 * The Python project at `dir`, or undefined when there is none that uses pytest or `unittest`
 * test cases, which pytest runs too.
 */
export function detectPython(dir: string): PythonProject | undefined {
  if (!usesPytest(dir) && !usesUnittest(dir)) return undefined;
  return {
    language: "python",
    testRunner: "pytest",
    pipInstalls: findPipInstalls(dir),
    ...layout(dir, (dirs) => dirs.filter((name) => existsSync(join(dir, name, "__init__.py")))),
  };
}

/**
 * Finds the language and test runner of the repository at `dir`. When both languages have a
 * supported runner, TypeScript wins. Throws a `DetectionError` when there is none.
 */
export function detectProject(dir: string): DetectedProject {
  const project = detectNode(dir) ?? detectPython(dir);
  if (project !== undefined) return project;
  if (existsSync(join(dir, "package.json"))) {
    throw new DetectionError("Found package.json but no supported test runner (Vitest, Jest, Mocha or node --test)");
  }
  if (PYTHON_MARKERS.some((name) => existsSync(join(dir, name)))) {
    throw new DetectionError("Found a Python project but no supported test runner (pytest or unittest)");
  }
  throw new DetectionError("No supported project found: expected package.json or a Python project file");
}
