import { describe, expect, it } from "vitest";
import { isTestOnlyDiff, parseHunks, parseRanges } from "../../src/git/diff.ts";

describe("parseHunks", () => {
  it("keeps the text of removed and added lines", () => {
    const patch = [
      "--- a/q.sql",
      "+++ b/q.sql",
      "@@ -1 +1,2 @@",
      "--- old comment",
      "\\ No newline at end of file",
      "+++ b/fake.ts",
      "+",
      "@@ -9 +10,0 @@ context",
      "-x",
    ].join("\n");
    expect([...parseHunks(patch)]).toEqual([
      [
        "q.sql",
        [
          { start: 1, removed: ["-- old comment"], added: ["++ b/fake.ts", ""] },
          { start: 10, removed: ["x"], added: [] },
        ],
      ],
    ]);
  });

  it("joins the two parts of a file that became a symbolic link", () => {
    const patch = ["--- a/a.ts", "+++ /dev/null", "@@ -1 +0,0 @@", "-old", "--- /dev/null", "+++ b/a.ts", "@@ -0,0 +1 @@", "+b.ts"].join("\n");
    expect(parseHunks(patch).get("a.ts")).toEqual([
      { start: 0, removed: ["old"], added: [] },
      { start: 1, removed: [], added: ["b.ts"] },
    ]);
  });
});

describe("parseRanges", () => {
  it("does not take changed lines for headers", () => {
    const patch = [
      "--- a/q.sql",
      "+++ b/q.sql",
      "@@ -1 +1,2 @@",
      "--- old comment",
      "\\ No newline at end of file",
      "+++ b/fake.ts",
      "+@@ -1 +50 @@",
      "@@ -9,0 +11 @@ context",
      "+x",
    ].join("\n");
    expect([...parseRanges(patch)]).toEqual([
      [
        "q.sql",
        [
          { start: 1, end: 2 },
          { start: 11, end: 11 },
        ],
      ],
    ]);
  });
});

describe("isTestOnlyDiff", () => {
  const adapter = { isTestPath: (path: string) => path.startsWith("test/") };

  it.each([
    [["test/a.ts", "test/b.ts"], true],
    [["test/a.ts", "src/a.ts"], false],
    [["package.json"], false],
    [[], false],
  ])("%j -> %s", (paths, expected) => {
    expect(isTestOnlyDiff(paths, adapter)).toBe(expected);
  });
});
