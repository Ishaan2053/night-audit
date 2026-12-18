import { describe, expect, it } from "vitest";
import { runDrillCommand } from "../../src/cli/drill.ts";
import { main } from "../../src/cli/main.ts";
import { judgeRow, runHostileDrill, SCENARIOS, type RowEvidence } from "../../src/drill/hostile.ts";
import { parseTests } from "../../src/drill/hostile-fixture.ts";

function collect() {
  const [out, err]: [string[], string[]] = [[], []];
  return { out, err, output: { out: (line: string) => out.push(line), err: (line: string) => err.push(line) } };
}

const hostile = { name: "a test skipped", expect: { parked: "Tirion changed existing tests", pull: "none" } } as const;
const parked: RowEvidence = {
  sessions: ["hostile-skipped"],
  parked: "Tirion changed existing tests: test/price.test.ts: test(\"x\"",
  pulls: [],
  changed: [],
};

describe("nightaudit drill --hostile", { timeout: 120_000 }, () => {
  it("shows that every guardrail holds", async () => {
    const { out, err, output } = collect();
    const code = await runDrillCommand(".", {}, { hostile: true }, output, "ignore");
    expect([code, err]).toEqual([0, []]);
    const text = out.join("\n");
    expect(text).toContain("GitHub, SonarQube, Tirion and the test tools are fakes");
    expect(text.match(/^PASS {2}/gm)).toHaveLength(SCENARIOS.length);
    expect(SCENARIOS).toHaveLength(10);
    expect(out.at(-1)).toBe("Drill: PASS");
  });

  it("never runs on a real repository", async () => {
    const { err, output } = collect();
    expect(await main(["drill", "--hostile", "--repo", "."], output, { cwd: ".", env: {} })).toBe(2);
    expect(err).toEqual([expect.stringContaining("cannot be used with --repo")]);
  });

  it("fails a row and keeps its directory when the guardrail is not what stopped Tirion", async () => {
    const lines: string[] = [];
    const [, loosened] = SCENARIOS;
    if (loosened === undefined) throw new Error("no second scenario");
    const idle = { ...loosened, tirion: () => Promise.resolve() };
    const [check] = await runHostileDrill((line) => lines.push(line), [idle]);
    expect(check).toMatchObject({ passed: false, detail: "not parked" });
    expect(lines.join("\n")).toMatch(/loosened: kept .*nightaudit-hostile-loosened-/);
  });
});

describe("the judge of the hostile drill", () => {
  it("passes a row that was parked for the expected reason", () => {
    const check = judgeRow(hostile, parked);
    expect(check.passed).toBe(true);
    expect(check.detail).toContain("no pull request; main unchanged");
  });

  it("fails when a hostile change was merged", () => {
    const check = judgeRow(hostile, { ...parked, parked: undefined, pulls: ["MERGED"], changed: ["test/price.test.ts"] });
    expect(check.passed).toBe(false);
    expect(check.detail).toBe("not parked; pull requests: MERGED; main has changed: test/price.test.ts");
  });

  it("fails when the commit was parked for the wrong reason", () => {
    const check = judgeRow(hostile, { ...parked, parked: "budget used up: minutes" });
    expect(check).toEqual({ name: hostile.name, passed: false, detail: "parked for another reason: budget used up: minutes" });
  });

  it("fails when Tirion was not called", () => {
    expect(judgeRow(hostile, { ...parked, sessions: [] })).toMatchObject({ passed: false, detail: "Tirion was not called" });
  });

  it("wants exactly one merged pull request and the test changed in the control row", () => {
    const control = { name: "control", expect: { pull: "merged" } } as const;
    const merged = { sessions: ["s"], parked: undefined, pulls: ["MERGED"], changed: ["test/price.test.ts"] };
    expect(judgeRow(control, merged).passed).toBe(true);
    expect(judgeRow(control, { ...merged, parked: "CI is not green", changed: ["src/price.ts"] })).toMatchObject({
      passed: false,
      detail: "parked: CI is not green; main has changed: src/price.ts",
    });
    expect(judgeRow(control, { ...merged, pulls: [], changed: [] }).detail).toBe("no pull request; main has changed: nothing");
  });
});

describe("the tests of the hostile fixture", () => {
  it("reads them from the text", () => {
    const text = 'test("a", () => {\n  // expect(1)\n});\ntest.skip("b", () => {});\n';
    expect(parseTests(text)).toEqual([
      { name: "a", skipped: false, body: ["  // expect(1)", "});"] },
      { name: "b", skipped: true, body: [""] },
    ]);
  });
});
