import { describe, expect, it } from "vitest";
import { isTestOnlyDiff, parseRanges } from "../../src/git/diff.ts";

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
