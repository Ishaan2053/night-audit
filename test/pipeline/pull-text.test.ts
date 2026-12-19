import { describe, expect, it } from "vitest";
import type { AnalystBrief } from "../../src/agents/analyst-brief.ts";
import { pullText, type PushedFix } from "../../src/pipeline/pull-text.ts";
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

describe("pullText", () => {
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
