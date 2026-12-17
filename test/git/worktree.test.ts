import { chmodSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { withWorktree, WORKTREE_DIR } from "../../src/git/worktree.ts";
import { TempRepo } from "./temp-repo.ts";

const branch = "nightaudit/abc123-fixer";
let repo: TempRepo;
let base: string;
let path: string;

beforeEach(() => {
  repo = new TempRepo();
  repo.write("a.ts", "1\n");
  base = repo.commit("first");
  path = join(repo.dir, WORKTREE_DIR, "abc123-fixer");
});
afterEach(() => {
  repo.remove();
});

function expectNoWorktree(): void {
  expect(existsSync(path)).toBe(false);
  expect(repo.run("worktree", "list", "--porcelain").match(/^worktree /gm)).toHaveLength(1);
}

describe("withWorktree", () => {
  it("keeps the commits on the branch, removes the worktree and leaves main alone", async () => {
    const sha = await withWorktree(repo.git, { branch, base }, async (worktree) => {
      writeFileSync(join(worktree.dir, "a.ts"), "2\n");
      await worktree.run(["commit", "--quiet", "--all", "-m", "fix"]);
      writeFileSync(join(worktree.dir, "untracked.ts"), "");
      return (await worktree.run(["rev-parse", "HEAD"])).trim();
    });
    expectNoWorktree();
    expect(repo.run("rev-parse", branch)).toBe(sha);
    expect(repo.run("rev-parse", "main")).toBe(base);
  });

  it("removes the worktree when the work fails", async () => {
    const work = withWorktree(repo.git, { branch, base }, () => {
      throw new Error("tests failed");
    });
    await expect(work).rejects.toThrow("tests failed");
    expectNoWorktree();
  });

  it("reports a base that does not exist", async () => {
    await expect(withWorktree(repo.git, { branch, base: "missing" }, () => 1)).rejects.toThrow("git worktree failed");
    expectNoWorktree();
  });

  it.each([
    ["a complete worktree", () => undefined],
    [
      "a locked worktree without files",
      () => {
        repo.run("worktree", "lock", path);
        rmSync(path, { recursive: true });
      },
    ],
    [
      "a directory git does not know",
      () => {
        repo.run("worktree", "remove", "--force", path);
        mkdirSync(path);
        writeFileSync(join(path, "left.ts"), "");
      },
    ],
  ])("starts over after a kill left %s", async (_label, damage) => {
    repo.run("worktree", "add", "--quiet", "-b", branch, path);
    writeFileSync(join(path, "a.ts"), "half done\n");
    damage();
    const head = await withWorktree(repo.git, { branch, base }, async (worktree) => {
      expect(await worktree.run(["status", "--porcelain"])).toBe("");
      return worktree.run(["rev-parse", "HEAD"]);
    });
    expect(head.trim()).toBe(base);
    expectNoWorktree();
  });

  it("gives a later attempt its own directory and removes that of the earlier one", async () => {
    repo.run("worktree", "add", "--quiet", "-b", branch, path);
    await withWorktree(repo.git, { branch, base, attempt: 2 }, (worktree) => {
      expect(worktree.dir).toBe(`${path}.2`);
      expect(existsSync(path)).toBe(false);
    });
    expect(existsSync(`${path}.2`)).toBe(false);
    expectNoWorktree();
  });

  it("does not run the repository's hooks", async () => {
    const hook = join(repo.dir, ".git/hooks/post-checkout");
    mkdirSync(join(repo.dir, ".git/hooks"), { recursive: true });
    writeFileSync(hook, "#!/bin/sh\nexit 1\n");
    chmodSync(hook, 0o755);
    await expect(withWorktree(repo.git, { branch, base }, () => "ok")).resolves.toBe("ok");
  });

  it.each(["main", "nightaudit/../../x", "nightaudit/a/b", "nightaudit/"])("refuses the branch %j", async (name) => {
    await expect(withWorktree(repo.git, { branch: name, base }, () => 1)).rejects.toThrow("Invalid fix branch");
  });
});
