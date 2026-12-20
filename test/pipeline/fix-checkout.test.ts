import { describe, expect, it } from "vitest";
import type { RepoAdapter } from "../../src/adapters/types.ts";
import type { Git } from "../../src/git/command.ts";
import { FixCheckout, isToolCache, TOOL_CACHE_PATHS } from "../../src/pipeline/fix-checkout.ts";

const OLD_HEAD = "a".repeat(40);
const NEW_HEAD = "b".repeat(40);

/** Just enough git for `commit`: untracked files, an index and one head. */
class FakeGit implements Git {
  readonly dir = "/fake";
  untracked: string[] = [];
  readonly staged: string[] = [];
  readonly calls: string[][] = [];
  #head = OLD_HEAD;

  run(args: readonly string[]): Promise<string> {
    this.calls.push([...args]);
    return Promise.resolve(this.#answer(args));
  }

  #answer(args: readonly string[]): string {
    const subcommand = args[args[0] === "-c" ? 2 : 0];
    if (subcommand === "ls-files") return this.untracked.map((path) => `${path}\0`).join("");
    if (subcommand === "add" && args[1] === "--") this.staged.push(...args.slice(2));
    if (subcommand === "diff") return this.staged.join("\n");
    if (subcommand === "commit") this.#head = NEW_HEAD;
    if (subcommand === "rev-parse") return `${this.#head}\n`;
    return "";
  }
}

const adapter = {
  install: () => Promise.resolve(),
  runTests: () => Promise.resolve({ passed: true, tests: [] }),
} as unknown as RepoAdapter;

/** Prepares a checkout with `leftovers`, lets `created` appear and commits. */
async function commitWith(created: string[], leftovers: string[] = []) {
  const git = new FakeGit();
  git.untracked = leftovers;
  const lines: string[] = [];
  const checkout = await FixCheckout.prepare(git, adapter, OLD_HEAD, (line) => lines.push(line));
  git.untracked = [...leftovers, ...created];
  const head = await checkout.commit("fix");
  return { git, lines, head };
}

describe("FixCheckout.commit and tool caches", () => {
  it("commits a new test file but not a pnpm store", async () => {
    const { git, lines, head } = await commitWith([".pnpm-store/v11/index.db", "test/a.test.ts"]);
    expect(git.staged).toEqual(["test/a.test.ts"]);
    expect(head).toBe(NEW_HEAD);
    expect(lines).toEqual(["not committing tool caches: .pnpm-store/v11/index.db"]);
  });

  it("skips a nested node_modules and commits src/coverage.ts", async () => {
    const { git } = await commitWith(["packages/a/node_modules/x/index.js", "src/coverage.ts", "coverage/lcov.info"]);
    expect(git.staged).toEqual(["src/coverage.ts"]);
  });

  it("changes nothing when only caches are new, so the head stays the old one", async () => {
    const { git, head } = await commitWith(["__pycache__/a.pyc", ".pytest_cache/v/cache/nodeids", ".mutmut-cache"]);
    expect(git.staged).toEqual([]);
    expect(git.calls.some((args) => args.includes("commit"))).toBe(false);
    expect(head).toBe(OLD_HEAD);
  });

  it("keeps `add --update` for tracked files and leaves out the leftovers of prepare", async () => {
    const { git } = await commitWith(["src/new.ts"], ["lockfile"]);
    expect(git.calls[1]).toEqual(["add", "--update"]);
    expect(git.staged).toEqual(["src/new.ts"]);
  });

  it("logs at most five paths in one line", async () => {
    const created = ["a", "b", "c", "d", "e", "f", "g"].map((name) => `node_modules/${name}.js`);
    const { lines } = await commitWith(created);
    expect(lines).toEqual([
      "not committing tool caches: node_modules/a.js, node_modules/b.js, node_modules/c.js, node_modules/d.js, node_modules/e.js +2 more",
    ]);
  });

  it("logs nothing without caches", async () => {
    expect((await commitWith(["src/a.ts"])).lines).toEqual([]);
  });
});

describe("isToolCache", () => {
  it.each([
    ".npm/_cacache/index",
    ".yarn/cache/x.zip",
    "web/.yarn/unplugged/x/package.json",
    ".stryker-tmp/sandbox/a.ts",
    ".mypy_cache/3.12/a.json",
    ".venv/bin/python",
    "py/.mutmut-cache",
  ])("knows %s", (path) => {
    expect(isToolCache(path)).toBe(true);
  });

  it.each(["src/coverage.ts", "node_modules.md", ".yarn/releases/yarn.cjs", "cache/a", "src/.npmrc", "my.venv/a"])(
    "leaves %s alone",
    (path) => {
      expect(isToolCache(path)).toBe(false);
    },
  );

  it("lists every cache once", () => {
    expect(new Set(TOOL_CACHE_PATHS).size).toBe(TOOL_CACHE_PATHS.length);
  });
});
