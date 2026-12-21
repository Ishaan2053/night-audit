import { testKey } from "../adapters/baseline.ts";
import type { Baseline, FileRanges, RepoAdapter, TestCase, TestRun } from "../adapters/types.ts";
import type { Git } from "../git/command.ts";
import { diffFiles, diffText, touchedPaths, type FileText, type LineRange } from "../git/diff.ts";
import { resolveCommit } from "../git/remote.ts";
import { testProblems, type TestProblem } from "./test-rules.ts";

async function untrackedFiles(worktree: Git): Promise<string[]> {
  const stdout = await worktree.run(["ls-files", "--others", "--exclude-standard", "-z"]);
  return stdout.split("\0").filter((path) => path !== "");
}

/**
 * Directories, and the `.mutmut-cache` file, that package managers and test tools write into the
 * worktree while Tirion works. They are never part of a fix, and a repository's `.gitignore` often
 * does not list them: on pathe, a pnpm store in the worktree parked two repairs. Matched by whole
 * path segments at any depth, so `coverage/lcov.info` is a cache and `src/coverage.ts` is not.
 */
export const TOOL_CACHE_PATHS: readonly string[] = [
  ".pnpm-store",
  "node_modules",
  ".npm",
  ".yarn/cache",
  ".yarn/unplugged",
  ".stryker-tmp",
  "coverage",
  "__pycache__",
  ".pytest_cache",
  ".mypy_cache",
  ".venv",
  ".mutmut-cache",
];

const CACHE_SEGMENTS = TOOL_CACHE_PATHS.map((cache) => cache.split("/"));
const MAX_LOGGED_CACHE_PATHS = 5;

/** Whether a path, relative to the worktree, lies in a tool cache or is one. */
export function isToolCache(path: string): boolean {
  const segments = path.split("/");
  return CACHE_SEGMENTS.some((cache) =>
    segments.some((_, start) => cache.every((segment, offset) => segments[start + offset] === segment)),
  );
}

function describeSkipped(paths: readonly string[]): string {
  const shown = paths.slice(0, MAX_LOGGED_CACHE_PATHS).join(", ");
  const more = paths.length - MAX_LOGGED_CACHE_PATHS;
  return `not committing tool caches: ${shown}${more > 0 ? ` +${String(more)} more` : ""}`;
}

function isInside({ start, end }: LineRange, ranges: readonly LineRange[]): boolean {
  return ranges.some((range) => range.start <= start && end <= range.end);
}

/** A worktree in which Tirion makes a fix, and the checks on what it did there. */
export class FixCheckout {
  readonly worktree: Git;
  readonly adapter: RepoAdapter;
  readonly #base: string;
  /** Files that installing the dependencies created, such as a lockfile. They are not part of a fix. */
  readonly #leftovers: ReadonlySet<string>;
  readonly #before: TestRun;
  readonly #log: (line: string) => void;

  /** Installs the dependencies and runs the tests once, to compare with later. */
  static async prepare(
    worktree: Git,
    adapter: RepoAdapter,
    base: string,
    log: (line: string) => void = () => undefined,
  ): Promise<FixCheckout> {
    await adapter.install();
    const before = await adapter.runTests();
    return new FixCheckout(worktree, adapter, base, new Set(await untrackedFiles(worktree)), before, log);
  }

  private constructor(
    worktree: Git,
    adapter: RepoAdapter,
    base: string,
    leftovers: ReadonlySet<string>,
    before: TestRun,
    log: (line: string) => void,
  ) {
    this.worktree = worktree;
    this.adapter = adapter;
    this.#base = base;
    this.#leftovers = leftovers;
    this.#before = before;
    this.#log = log;
  }

  /**
   * Commits what Tirion changed and returns the newest commit, which is the old one without changes.
   * New files in tool caches are left out; tracked files are committed as they are.
   */
  async commit(message: string): Promise<string> {
    await this.worktree.run(["add", "--update"]);
    const fresh = (await untrackedFiles(this.worktree)).filter((path) => !this.#leftovers.has(path));
    const skipped = fresh.filter(isToolCache);
    if (skipped.length > 0) this.#log(describeSkipped(skipped));
    const added = fresh.filter((path) => !isToolCache(path));
    if (added.length > 0) await this.worktree.run(["add", "--", ...added]);
    if ((await this.worktree.run(["diff", "--cached", "--name-only"])) !== "") {
      // The repository's hooks and a signing key could both wait for input.
      const options = ["--quiet", "--no-gpg-sign", "--message", message];
      await this.worktree.run(["-c", "core.hooksPath=/dev/null", "commit", ...options]);
    }
    return resolveCommit(this.worktree, "HEAD");
  }

  async reset(commit: string): Promise<void> {
    await this.worktree.run(["reset", "--quiet", "--hard", commit]);
  }

  async paths(head: string): Promise<string[]> {
    return touchedPaths(await diffFiles(this.worktree, this.#base, head));
  }

  /** Files that were changed outside the allowed lines. Adding lines to an allowed file is fine. */
  async outsideOf(allowed: readonly FileRanges[], head: string): Promise<string[]> {
    // Compared backwards, the ranges are the old lines that were changed or removed.
    const files = await diffFiles(this.worktree, head, this.#base);
    const isAllowed = (path: string, status: string, lines: readonly LineRange[]): boolean => {
      const ranges = allowed.find((file) => file.path === path)?.ranges ?? [];
      return status === "modified" && ranges.length > 0 && lines.every((range) => isInside(range, ranges));
    };
    return files.filter(({ path, status, ranges }) => !isAllowed(path, status, ranges)).map(({ path }) => path);
  }

  /**
   * What was done to the tests of the base other than adding to them, as `file: line`. Tests that
   * Tirion added itself are not in the base, so a later attempt may rewrite them.
   */
  async changedTests(head: string): Promise<TestProblem[]> {
    const files = await diffText(this.worktree, this.#base, head);
    const oldText = async ({ path, status }: FileText): Promise<string> =>
      status === "modified" && path.endsWith(".py") ? this.worktree.run(["cat-file", "blob", `${this.#base}:${path}`]) : "";
    const problems = await Promise.all(files.map(async (file) => testProblems(file, await oldText(file), this.adapter)));
    return problems.flat();
  }

  /** Runs the tests. `lost` are tests that passed before and are now skipped or gone. */
  async test({ flaky }: Baseline): Promise<{ failed: TestCase[]; lost: string[] }> {
    const after = await this.adapter.runTests();
    const failed = after.tests.filter(({ status }) => status === "failed");
    if (!after.passed && failed.length === 0) throw new Error("the test run failed without naming a failed test");
    const ran = new Set(after.tests.filter(({ status }) => status !== "skipped").map(testKey));
    const unstable = new Set(flaky.map(testKey));
    const lost = this.#before.tests.filter(
      (test) => test.status === "passed" && !ran.has(testKey(test)) && !unstable.has(testKey(test)),
    );
    return { failed, lost: lost.map(({ file, name }) => `${file}: ${name}`) };
  }
}
