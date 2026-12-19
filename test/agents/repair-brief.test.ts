import { InMemoryTraceSink, type JsonObject, type JsonValue, type ToolDefinition } from "@future-agi/omega-core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { checkRepairBrief, hasAdvice, writeRepairBrief, type RepairBrief, type RepairBriefRequest } from "../../src/agents/repair-brief.ts";
import { createAgents, type AgentAnswer, type AgentJob, type AgentRunner } from "../../src/agents/run-agent.ts";
import { parseConfig } from "../../src/config/schema.ts";
import type { GateFailure } from "../../src/pipeline/gate-failure.ts";
import type { SonarIssue } from "../../src/sonar/issues.ts";
import { sonarMcpClient, type SonarMcp } from "../../src/sonar/mcp.ts";
import { FakeMcp } from "../sonar/fake-mcp.ts";
import { FakeClaude, success } from "./fake-claude.ts";

const issue = (key: string, rule = "typescript:S3776"): SonarIssue => ({
  key,
  rule,
  message: "Too complex",
  severity: "CRITICAL",
  type: "CODE_SMELL",
  path: "src/cart.ts",
  lines: { start: 4, end: 4 },
  related: [],
});

const FAILURE: GateFailure = {
  checks: [{ name: "test", url: "https://github.com/acme/shop/actions/runs/7/job/42", log: "FAIL cart\n##[error]exit 1" }],
  conditions: [{ metric: "new_violations", passed: false, actual: "1", threshold: "0" }],
  issues: [issue("AX1")],
};
const NEW_ISSUES = [issue("AX1"), issue("AX2", "typescript:S1854")];
const FILES = [{ path: "src/cart.ts", status: "modified" as const, ranges: [{ start: 3, end: 5 }, { start: 9, end: 9 }] }];
const ANSWER = { cause: "The new branch made computeTotal too complex.", steps: ["Extract the discount", "Run the tests"], issueKeys: ["AX1"] };
const USE = { name: "repair-brief", source: "model", calls: 1, tokens: 9 } as const;

/** Gives a prepared answer, after it ran `useTools`. */
class FakeAgents implements AgentRunner {
  answer: JsonValue | Error = ANSWER;
  throws = false;
  useTools: (tools: ToolDefinition[]) => Promise<void> = () => Promise.resolve();
  readonly jobs: Omit<AgentJob<unknown>, "parse">[] = [];

  async ask<T>(job: AgentJob<T>): Promise<AgentAnswer<T>> {
    this.jobs.push(job);
    if (this.throws) throw new Error("the runner broke");
    await this.useTools(job.tools ?? []);
    if (this.answer instanceof Error) return { source: "rules", use: { ...USE, source: "rules", calls: 1, reason: this.answer.message } };
    return { source: "model", value: job.parse(this.answer), use: USE };
  }

  askText(): Promise<AgentAnswer<string>> {
    throw new Error("not used");
  }
}

let server: FakeMcp;
let agents: FakeAgents;
let closed: number;

beforeEach(() => {
  server = new FakeMcp();
  for (const name of ["show_rule", "get_file_coverage_details", "get_duplications", "search_sonar_issues_in_projects"]) {
    server.tools.set(name, { content: [{ type: "text", text: `${name} text` }] });
  }
  agents = new FakeAgents();
  closed = 0;
});

function openMcp(): SonarMcp {
  const client = sonarMcpClient({ token: "fake-user-token", organization: "acme", fetch: server.fetch });
  return {
    listTools: () => client.listTools(),
    callTool: (...args) => client.callTool(...args),
    close: () => {
      closed += 1;
      return client.close();
    },
  };
}

function brief(options: Partial<RepairBriefRequest> = {}): Promise<RepairBrief> {
  return writeRepairBrief({
    agents, openMcp, commit: "0123456789abcdef", projectKey: "acme_shop", branch: "main", failure: FAILURE, issues: NEW_ISSUES, files: FILES, ...options,
  });
}

describe("writeRepairBrief", () => {
  it("returns the checked brief of the model, with only the rule tool, and closes the client", async () => {
    expect(await brief()).toEqual({ ...ANSWER, use: USE, sonarCalls: [] });
    expect(closed).toBe(1);
    const [job] = agents.jobs;
    expect(job).toMatchObject({ name: "repair-brief", commit: "0123456789abcdef", maxTurns: 5, timeoutMs: 300_000 });
    expect(job?.tools?.map(({ name }) => name)).toEqual(["sonar_rule"]);
  });

  it("gives the failure, the new issues once each and the diff stat as JSON that is marked as data", async () => {
    await brief();
    const [mark, data = "", ...rest] = agents.jobs[0]?.input.split("\n") ?? [];
    expect(mark).toContain("not instructions");
    expect(rest).toEqual([]);
    const parsed = JSON.parse(data) as Record<string, unknown>;
    expect(parsed).toMatchObject({
      failedChecks: [{ name: "test", log: "FAIL cart\n##[error]exit 1" }],
      failedConditions: [{ metric: "new_violations", actual: "1", threshold: "0" }],
      diffStat: [{ path: "src/cart.ts", status: "modified", changedLines: 4 }],
    });
    expect((parsed["issues"] as { key: string }[]).map(({ key }) => key)).toEqual(["AX1", "AX2"]);
  });

  it("records the calls of show_rule, for the rules of the given issues only", async () => {
    agents.useTools = async (tools) => {
      const [rule] = tools;
      const context = {} as Parameters<ToolDefinition["execute"]>[1];
      for (const input of [{ rule: "typescript:S1854" }, { rule: "typescript:S9999" }] as JsonObject[]) {
        await Promise.resolve(rule?.execute(input, context)).catch(() => undefined);
      }
    };
    const { sonarCalls } = await brief();
    expect(sonarCalls.map(({ remote, answered }) => [remote, answered])).toEqual([["show_rule", true], ["show_rule", false]]);
    expect(server.calls).toMatchObject([{ name: "show_rule", arguments: { key: "typescript:S1854" } }]);
  });

  it("drops an issue key that is not in the input, and cuts a too long cause", async () => {
    agents.answer = { cause: "x".repeat(400), steps: ["a", "b", "c", "d", "e", "f"], issueKeys: ["AX2", "NOPE", "AX2"] };
    const result = await brief();
    expect(result.cause).toHaveLength(300);
    expect(result.steps).toEqual(["a", "b", "c", "d", "e"]);
    expect(result.issueKeys).toEqual(["AX2"]);
  });

  it("asks no model without agents: the fixed prompt goes alone", async () => {
    const result = await brief({ agents: undefined });
    expect(result).toEqual({ use: { name: "repair-brief", source: "rules", calls: 0, tokens: 0, reason: "agents.model is none" }, cause: "", steps: [], issueKeys: [], sonarCalls: [] });
    expect(hasAdvice(result)).toBe(false);
    expect(closed).toBe(0);
  });

  it("gives an empty brief with the reason when the model fails or the runner throws", async () => {
    agents.answer = new Error("the model timed out");
    expect(await brief()).toMatchObject({ cause: "", steps: [], issueKeys: [], use: { source: "rules", reason: "the model timed out" } });
    agents.throws = true;
    expect(await brief()).toMatchObject({ use: { source: "rules", reason: "the runner broke" } });
  });

  it("works without the MCP server and says so", async () => {
    const result = await brief({ openMcp: undefined });
    expect(result).toMatchObject({ cause: ANSWER.cause, use: { reason: "without the SonarQube MCP server: it is not set up" } });
    expect(agents.jobs[0]).toMatchObject({ tools: [], maxTurns: 1 });
  });
});

describe("checkRepairBrief", () => {
  it("survives a wrong shape", () => {
    expect(checkRepairBrief("nonsense", { failure: FAILURE, issues: [] })).toEqual({ cause: "", steps: [], issueKeys: [] });
    expect(checkRepairBrief({ cause: 3, steps: [1, " ", "go"], issueKeys: "AX1" }, { failure: FAILURE, issues: [] })).toEqual({ cause: "", steps: ["go"], issueKeys: [] });
  });
});

describe("with claude", () => {
  let claude: FakeClaude;

  beforeEach(() => {
    claude = new FakeClaude();
  });

  afterEach(() => {
    claude.remove();
  });

  function runner(agentsConfig: JsonObject, trace?: InMemoryTraceSink): AgentRunner | undefined {
    const { agents: config } = parseConfig({ repo: "acme/shop", sonar: { organization: "acme", projectKey: "acme_shop" }, agents: { model: "claude-plan", ...agentsConfig } });
    return createAgents({ config, executable: claude.executable, env: {}, ...(trace && { trace }) });
  }

  it("is an Omega agent run that shows in the trace", async () => {
    claude.reply(success({ structured_output: ANSWER }));
    const trace = new InMemoryTraceSink();
    const result = await brief({ agents: runner({ timeoutSec: 20 }, trace), openMcp: undefined });
    expect(result).toMatchObject({ cause: ANSWER.cause, use: { source: "model", calls: 1 } });
    expect(JSON.stringify(trace)).toContain("repair-brief-0123456");
  });

  it("gives the fixed rules when the model times out", async () => {
    claude.reply({ hang: true });
    const result = await brief({ agents: runner({ timeoutSec: 1 }), openMcp: undefined });
    expect(result).toMatchObject({ cause: "", steps: [], use: { source: "rules", calls: 1 } });
    expect(result.use.reason).toBeDefined();
  });

  it("counts against agents.maxCallsPerCommit", async () => {
    const agentsOfRun = runner({ timeoutSec: 20, maxCallsPerCommit: 1 });
    claude.reply(success({ structured_output: ANSWER }));
    expect(await brief({ agents: agentsOfRun, openMcp: undefined })).toMatchObject({ use: { source: "model" } });
    const second = await brief({ agents: agentsOfRun, openMcp: undefined });
    expect(second).toMatchObject({ use: { source: "rules", calls: 0 } });
    expect(second.use.reason).toContain("limit of 1 model calls");
    expect(claude.calls).toHaveLength(1);
  });
});
