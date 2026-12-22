import { existsSync } from "node:fs";
import { basename, dirname } from "node:path";
import { describe, expect, it } from "vitest";
import { withTempDir } from "../src/adapters/shared.ts";
import { withDetachedWorktree } from "../src/git/worktree.ts";
import { ownedTempName, tempOwner } from "../src/temp-name.ts";
import { TempRepo } from "./git/temp-repo.ts";

describe("tempOwner", () => {
  it("reads the pid from the names that ownedTempName makes", () => {
    expect(ownedTempName()).toBe(`nightaudit-${String(process.pid)}-`);
    expect(ownedTempName("worktree")).toBe(`nightaudit-worktree-${String(process.pid)}-`);
    expect(tempOwner(`${ownedTempName()}a1B2c3`)).toBe(process.pid);
    expect(tempOwner(`${ownedTempName("worktree")}a1B2c3`)).toBe(process.pid);
  });

  it.each(["nightaudit-abcdef", "nightaudit-123456", "nightaudit-worktree-123456", "nightaudit-drill-123456", "nightaudit-hostile-7-abcdef", "nightaudit-0-abcdef", "other-7-abcdef"])(
    "finds no pid in %s",
    (name) => {
      expect(tempOwner(name)).toBeUndefined();
    },
  );
});

describe("the temp folders of a run", () => {
  it("withTempDir names its folder after this process and removes it", async () => {
    const dir = await withTempDir((path) => Promise.resolve(path));
    expect(tempOwner(basename(dir))).toBe(process.pid);
    expect(existsSync(dir)).toBe(false);
  });

  it("withDetachedWorktree names its folder after this process and removes it", async () => {
    const repo = new TempRepo();
    try {
      repo.commit("first");
      const dir = dirname(await withDetachedWorktree(repo.git, "HEAD", (tree) => Promise.resolve(tree.dir)));
      expect(basename(dir)).toMatch(/^nightaudit-worktree-/);
      expect(tempOwner(basename(dir))).toBe(process.pid);
      expect(existsSync(dir)).toBe(false);
    } finally {
      repo.remove();
    }
  });
});
