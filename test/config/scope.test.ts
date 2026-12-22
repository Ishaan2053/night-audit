import { describe, expect, it } from "vitest";
import { isInScope, scopedFiles, type Scope } from "../../src/config/scope.ts";

const SRC: Scope = { include: ["src/**"], exclude: [] };
const WITHOUT_GENERATED: Scope = { include: ["src/**"], exclude: ["src/generated/**", "**/*.gen.ts"] };

describe("scope", () => {
  it("matches paths against the globs", () => {
    expect(isInScope(SRC, "src/a/b.ts")).toBe(true);
    expect(isInScope(SRC, "README.md")).toBe(false);
  });

  it.each([
    ["src/a.ts", true],
    ["src/generated/a.ts", false],
    ["src/generated/deep/a.ts", false],
    ["src/api.gen.ts", false],
    ["README.md", false],
  ])("lets exclude win over include: %s", (path, expected) => {
    expect(isInScope(WITHOUT_GENERATED, path)).toBe(expected);
  });

  it("leaves out a file that include names exactly", () => {
    expect(isInScope({ include: ["src/a.ts"], exclude: ["src/**"] }, "src/a.ts")).toBe(false);
  });

  it("keeps changed files in scope that are not deleted", () => {
    const changed = [
      { path: "src/a.ts", status: "modified" },
      { path: "src/b.ts", status: "deleted" },
      { path: "docs/c.md", status: "added" },
    ];
    expect(scopedFiles(SRC, changed)).toEqual([{ path: "src/a.ts", status: "modified" }]);
  });

  it("drops changed files that are excluded", () => {
    const changed = [
      { path: "src/a.ts", status: "modified" },
      { path: "src/generated/b.ts", status: "added" },
    ];
    expect(scopedFiles(WITHOUT_GENERATED, changed)).toEqual([{ path: "src/a.ts", status: "modified" }]);
    expect(scopedFiles(SRC, changed)).toEqual(changed);
  });
});
