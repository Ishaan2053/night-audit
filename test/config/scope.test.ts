import { describe, expect, it } from "vitest";
import { isInScope, scopedFiles } from "../../src/config/scope.ts";

describe("scope", () => {
  it("matches paths against the globs", () => {
    expect(isInScope(["src/**"], "src/a/b.ts")).toBe(true);
    expect(isInScope(["src/**"], "README.md")).toBe(false);
  });

  it("keeps changed files in scope that are not deleted", () => {
    const changed = [
      { path: "src/a.ts", status: "modified" },
      { path: "src/b.ts", status: "deleted" },
      { path: "docs/c.md", status: "added" },
    ];
    expect(scopedFiles(["src/**"], changed)).toEqual([{ path: "src/a.ts", status: "modified" }]);
  });
});
