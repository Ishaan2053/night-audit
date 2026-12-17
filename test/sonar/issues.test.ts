import { describe, expect, it } from "vitest";
import { issuesOnTouchedLines, parseIssue } from "../../src/sonar/issues.ts";
import { PROJECT, rawIssue } from "./fake-sonar.ts";

const range = (startLine: number, endLine: number) => ({ textRange: { startLine, endLine } });
const issue = (more: Record<string, unknown>) => parseIssue(rawIssue("I1", 1, more), PROJECT);

describe("parseIssue", () => {
  it("reads the fields, the path and the related locations", () => {
    const location = { component: `${PROJECT}:src/tax.ts`, ...range(8, 9), msg: "+1" };
    expect(issue({ ...range(3, 5), flows: [{ locations: [location] }] })).toEqual({
      key: "I1",
      rule: "typescript:S1854",
      message: "Remove this useless assignment.",
      severity: "MAJOR",
      type: "CODE_SMELL",
      path: "src/price.ts",
      lines: { start: 3, end: 5 },
      related: [{ path: "src/tax.ts", lines: { start: 8, end: 9 } }],
    });
  });

  it("accepts issues without lines or without a file", () => {
    expect(issue({ textRange: undefined })).toMatchObject({ path: "src/price.ts", lines: undefined });
    expect(issue({ component: PROJECT, textRange: undefined })).toMatchObject({ path: "", lines: undefined });
  });
});

describe("issuesOnTouchedLines", () => {
  const files = [
    { path: "src/price.ts", ranges: [{ start: 10, end: 12 }, { start: 20, end: 20 }] },
    { path: "src/removed-lines.ts", ranges: [] },
  ];
  const other = `${PROJECT}:src/other.ts`;
  const flow = (component: string, line: number) => ({
    flows: [{ locations: [{ component, ...range(line, line) }] }],
  });

  it.each([
    [true, "starts on the last touched line", range(12, 15)],
    [true, "ends on the first touched line", range(5, 10)],
    [true, "surrounds a touched line", range(15, 30)],
    [false, "is between touched lines", range(13, 19)],
    [false, "is in a file that was not touched", { component: other, ...range(10, 10) }],
    [true, "is about a touched file as a whole", { textRange: undefined }],
    [false, "is about the project", { component: PROJECT, textRange: undefined }],
    [false, "is in a file that only lost lines", { component: `${PROJECT}:src/removed-lines.ts`, ...range(1, 1) }],
    [true, "has a related location on a touched line", { ...range(1, 1), ...flow(`${PROJECT}:src/price.ts`, 11) }],
    [false, "has a related location elsewhere", { ...range(1, 1), ...flow(other, 11) }],
  ])("is %s when the issue %s", (kept, _name, more) => {
    expect(issuesOnTouchedLines([issue(more)], files)).toHaveLength(kept ? 1 : 0);
  });
});
