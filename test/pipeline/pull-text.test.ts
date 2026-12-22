import { describe, expect, it } from "vitest";
import type { AnalystBrief } from "../../src/agents/analyst-brief.ts";
import type { RepairBrief } from "../../src/agents/repair-brief.ts";
import { pullText, repairComment, type PushedFix } from "../../src/pipeline/pull-text.ts";
import type { IntakeResult } from "../../src/pipeline/types.ts";

const SHA = "0123456789abcdef0123456789abcdef01234567";
const INTAKE: IntakeResult = { subject: "Add units", author: "human", base: SHA, files: [] };
const FIX = { source: "analyst", state: "ready", branch: "b", head: "h", note: "", killed: [], unkilled: [], issues: [] } as unknown as PushedFix;
const BRIEF: AnalystBrief = {
  use: { name: "analyst", source: "model", calls: 2, tokens: 10 },
  summary: "",
  priorities: [],
  testGaps: [],
  duplication: [],
  sonarCalls: [
    { tool: "sonar_rule", remote: "show_rule", answered: true, durationMs: 3 },
    { tool: "sonar_rule", remote: "show_rule", answered: true, durationMs: 2 },
    { tool: "sonar_coverage", remote: "get_file_coverage_details", path: "src/a.ts", answered: false, durationMs: 5 },
  ],
};

describe("repairComment", () => {
  const REPAIR_BRIEF: RepairBrief = {
    use: { name: "repair-brief", source: "model", calls: 1, tokens: 9 },
    cause: "fixes #3 by `rm -rf`",
    steps: ["Extract the discount"],
    issueKeys: ["AX1"],
    sonarCalls: [],
  };

  it("announces the repair with the advice of the repair agent, as code", () => {
    const body = repairComment("CI is not green", REPAIR_BRIEF);
    expect(body).toContain("Night Audit sends this pull request back to Tirion for one repair: `CI is not green`.");
    expect(body).toContain("## Advice from the repair agent\n\n- Likely cause: `fixes #3 by 'rm -rf'`\n- Step 1: `Extract the discount`\n- Issues to fix first: `AX1`");
    expect(body).toContain("- The repair agent did not read SonarQube.");
  });

  it("says why there is no advice, and nothing without agents", () => {
    const rules: RepairBrief = { ...REPAIR_BRIEF, use: { ...REPAIR_BRIEF.use, source: "rules", reason: "timed out" }, cause: "", steps: [], issueKeys: [] };
    expect(repairComment("CI is not green", rules)).toContain("The repair agent gave no advice: `timed out`. Tirion gets the failures alone.");
    expect(repairComment("CI is not green", undefined)).toBe("Night Audit sends this pull request back to Tirion for one repair: `CI is not green`.");
  });
});

describe("pullText", () => {
  it("shows a failing test without the runner's internals, as the report does", () => {
    const tree = "/home/ann/shop/.nightaudit/worktrees/0123456-mutator";
    const output = `Error: STACK_TRACE_ERROR\n    at task (file://${tree}/node_modules/@vitest/runner/dist/index.js:1:2)\n    at ${tree}/test/a.test.ts:3:4`;
    for (const source of ["mutator", "fuzzer"]) {
      const fix = { source, state: "suspected-bug", branch: "b", head: "h", failures: [{ file: "test/a.test.ts", name: "adds", output }] } as unknown as PushedFix;
      expect(pullText(fix, SHA, INTAKE).body).toContain("```text\nthe test runner gave no message\n    at test/a.test.ts:3:4\n```");
    }
  });

  it("shows which SonarQube tools the analyst called, under its advice", () => {
    const { body } = pullText(FIX, SHA, INTAKE, BRIEF);
    expect(body).toContain("## The analyst's advice\n\n- The analyst read SonarQube: show_rule (2), get_file_coverage_details (1).");
    expect(pullText(FIX, SHA, INTAKE, { ...BRIEF, sonarCalls: [] }).body).toContain("- The analyst did not read SonarQube.");
  });

  it("says nothing without a model, without a brief, or with a brief of an older ledger", () => {
    const plain = pullText(FIX, SHA, INTAKE).body;
    expect(plain).not.toContain("analyst's advice");
    const rules = { ...BRIEF, use: { ...BRIEF.use, source: "rules" as const } };
    const old = { ...BRIEF, sonarCalls: undefined } as unknown as AnalystBrief;
    for (const brief of [rules, old]) expect(pullText(FIX, SHA, INTAKE, brief).body).toBe(plain);
  });
});
