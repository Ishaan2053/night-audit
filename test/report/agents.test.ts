import { describe, expect, it } from "vitest";
import type { AgentUse } from "../../src/agents/run-agent.ts";
import { agentRows } from "../../src/report/agents.ts";

const model = (name: string, calls = 1, tokens = 100): AgentUse => ({ name, source: "model", calls, tokens });
const rules = (name: string, reason?: string): AgentUse => ({ name, source: "rules", calls: 0, tokens: 0, ...(reason !== undefined && { reason }) });

describe("agentRows", () => {
  it("is empty when no agent ran, as in an old ledger", () => {
    expect(agentRows([])).toEqual([]);
    expect(agentRows([{ sha: "a" }, { sha: "b", analyst: {}, fixer: { agents: [] } }])).toEqual([]);
  });

  it("counts commits, answers, calls and tokens per agent, and keeps the last reason", () => {
    const rows = agentRows([
      { sha: "a", analyst: { agents: [model("analyst", 2, 1000)] }, fixer: { agents: [rules("triage", "first"), model("reviewer"), model("reviewer")] } },
      { sha: "b", analyst: { agents: [rules("analyst", "busy")] }, fixer: { agents: [rules("triage", "second"), rules("triage")] } },
    ]);
    expect(rows).toEqual([
      { name: "analyst", commits: 2, model: 1, rules: 1, blocked: 0, calls: 2, tokens: 1000, lastReason: "busy" },
      { name: "triage", commits: 2, model: 0, rules: 3, blocked: 0, calls: 0, tokens: 0, lastReason: "second" },
      { name: "reviewer", commits: 1, model: 2, rules: 0, blocked: 0, calls: 2, tokens: 200 },
      { name: "repair-brief", commits: 0, model: 0, rules: 0, blocked: 0, calls: 0, tokens: 0 },
    ]);
  });

  it("counts the repair agent of each repair", () => {
    const rows = agentRows([{ sha: "a", repairs: [model("repair-brief", 1, 50), rules("repair-brief", "timed out")] }]);
    expect(rows.map(({ name }) => name)).toEqual(["analyst", "triage", "reviewer", "repair-brief"]);
    expect(rows[3]).toEqual({ name: "repair-brief", commits: 1, model: 1, rules: 1, blocked: 0, calls: 1, tokens: 50, lastReason: "timed out" });
  });

  it("does not count an agent that was not needed for a commit as fixed rules", () => {
    // Without survivors the Fixer asks no triage, so it records no use.
    const rows = agentRows([{ sha: "a", analyst: { agents: [model("analyst")] }, fixer: {} }]);
    expect(rows.find(({ name }) => name === "triage")).toEqual({ name: "triage", commits: 0, model: 0, rules: 0, blocked: 0, calls: 0, tokens: 0 });
  });

  it("counts the runs that a guardrail blocked", () => {
    const reason = "guardrail no-secrets blocked the analyst agent";
    const blocked: AgentUse = { ...rules("analyst", reason), guardrail: "no-secrets" };
    const rows = agentRows([{ sha: "a", analyst: { agents: [blocked] } }, { sha: "b", analyst: { agents: [rules("analyst", "busy")] } }]);
    expect(rows[0]).toMatchObject({ name: "analyst", rules: 2, blocked: 1, lastReason: "busy" });
  });
});
