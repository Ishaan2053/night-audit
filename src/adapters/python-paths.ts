import { existsSync } from "node:fs";
import { join, posix } from "node:path";

const TEST_FILE = /(?:^|\/)(?:test_[^/]*|[^/]*_test|conftest)\.py$/;
const TEST_DIR = /^tests?\//;
/** They run when the project is built or installed, not when it is tested. */
const BUILD_FILE = /(?:^|\/)setup\.py$/;

/**
 * Whether a path, relative to the repository, holds only test code. As for Node, a `tests`
 * directory inside the sources does not count: it can be shipped code.
 */
export function isPythonTestPath(path: string): boolean {
  const normal = posix.normalize(path);
  if (posix.isAbsolute(normal) || normal.startsWith("../")) return false;
  return TEST_FILE.test(normal) || TEST_DIR.test(normal);
}

/** Whether mutating the file says something about the tests. */
export function isPythonMutable(path: string): boolean {
  return path.endsWith(".py") && !BUILD_FILE.test(path) && !isPythonTestPath(path);
}

/**
 * The existing test file for a source file, or else the path for a new one. The tests of
 * `src/pkg/net/http.py` can be in `tests/pkg/net`, `tests/net` or `tests`.
 */
export function pythonTestFile(repo: string, testDirs: readonly string[], sourcePath: string): string {
  if (isPythonTestPath(sourcePath)) return sourcePath;
  const { dir, name } = posix.parse(sourcePath);
  const parts = dir.split("/").filter((part, index) => part !== "" && !(index === 0 && part === "src"));
  // The code of a package itself is in its __init__.py.
  const subject = name === "__init__" ? (parts.at(-1) ?? name) : name;
  const roots = testDirs.length > 0 ? testDirs : ["tests"];
  const dirs = roots.flatMap((root) =>
    [...parts.keys(), parts.length].map((skip) => posix.join(root, ...parts.slice(skip))),
  );
  const candidates = [...dirs, dir].flatMap((testDir) =>
    [`test_${subject}.py`, `${subject}_test.py`].map((file) => posix.join(testDir, file)),
  );
  return candidates.find((path) => existsSync(join(repo, path))) ?? posix.join(roots[0] ?? "", `test_${subject}.py`);
}
