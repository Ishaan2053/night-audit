import { existsSync } from "node:fs";
import { join, posix } from "node:path";

const SOURCE_FILE = /\.[cm]?[jt]sx?$/;
const DECLARATIONS = /\.d\.[cm]?ts$/;
const TEST_FILE = /\.(?:test|spec)\.[cm]?[jt]sx?$/;
const TEST_DIR = /(?:^(?:tests?|spec)\/)|(?:(?:^|\/)__tests__\/)/;

/**
 * Whether a path, relative to the repository, holds only test code. Guardrails rely on this,
 * so a `test` directory inside the sources does not count: it can be shipped code.
 */
export function isNodeTestPath(path: string): boolean {
  const normal = posix.normalize(path);
  if (posix.isAbsolute(normal) || normal.startsWith("../")) return false;
  return TEST_FILE.test(normal) || TEST_DIR.test(normal);
}

/** Whether Stryker can mutate the file and doing so says something about the tests. */
export function isMutable(path: string): boolean {
  return SOURCE_FILE.test(path) && !DECLARATIONS.test(path) && !isNodeTestPath(path);
}

/**
 * The file for the property tests of a source file: `<name>.fuzz.test<ext>` in the test directory
 * when there is one, next to the source otherwise.
 */
export function nodeFuzzFile(testDirs: readonly string[], sourcePath: string): string {
  const { dir, name, ext } = posix.parse(sourcePath);
  const inSources = dir.replace(/^(?:src|lib)(?:\/|$)/, "");
  const testDir = testDirs[0];
  const target = testDir === undefined ? dir : posix.join(testDir, inSources);
  const extension = SOURCE_FILE.test(ext) ? ext : ".ts";
  return posix.join(target, `${name}.fuzz.test${extension}`);
}

/**
 * The existing test file for a source file, or else the path for a new one: in the test
 * directory when there is one, next to the source otherwise.
 */
export function nodeTestFile(repo: string, testDirs: readonly string[], sourcePath: string): string {
  if (isNodeTestPath(sourcePath)) return sourcePath;
  const { dir, name, ext } = posix.parse(sourcePath);
  const inSources = dir.replace(/^(?:src|lib)(?:\/|$)/, "");
  const dirs = [
    ...testDirs.map((testDir) => posix.join(testDir, inSources)),
    dir,
    posix.join(dir, "__tests__"),
    ...testDirs,
  ];
  const extensions = [...new Set([ext, ".ts", ".tsx", ".js", ".mjs"])];
  const candidates = dirs.flatMap((testDir) =>
    extensions.flatMap((extension) =>
      ["test", "spec"].map((kind) => posix.join(testDir, `${name}.${kind}${extension}`)),
    ),
  );
  const fallback = posix.join(dirs[0] ?? dir, `${name}.test${ext}`);
  return candidates.find((path) => existsSync(join(repo, path))) ?? fallback;
}
