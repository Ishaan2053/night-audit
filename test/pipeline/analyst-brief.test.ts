import type { JsonValue, ToolDefinition } from "@future-agi/omega-core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { AnalystBrief } from "../../src/agents/analyst-brief.ts";
import type { AgentAnswer, AgentJob, AgentRunner, AgentUse } from "../../src/agents/run-agent.ts";
import type { AnalystResult, IntakeResult } from "../../src/pipeline/types.ts";
import { sonarMcpClient } from "../../src/sonar/mcp.ts";
import { fixIssuesPrompt } from "../../src/tirion/prompts.ts";
import { TempFork } from "../replay/fork.ts";
import { FakeMcp } from "../sonar/fake-mcp.ts";
import { CONFIG, SOURCE_FILE, World } from "./world.ts";

const ANSWER = {
  summary: "The smell on line 2 matters most",
  priorities: [{ issueKey: "i1", why: "it smells", approach: "remove the word" }],
  testGaps: [{ path: SOURCE_FILE, lines: { start: 1, end: 1 }, why: "nothing tests weak" }],
  duplication: [],
};
const USE: AgentUse = { name: "analyst", source: "model", calls: 1, tokens: 7 };

/** Answers every job with `answer`, or fails with it, after it looked up the coverage of the gap. */
class FakeAgents implements AgentRunner {
  answer: JsonValue | Error = ANSWER;
  readonly jobs: AgentJob<unknown>[] = [];

  async ask<T>(job: AgentJob<T>): Promise<AgentAnswer<T>> {
    this.jobs.push(job);
    const coverage = job.tools?.find(({ name }) => name === "sonar_coverage");
    const context = {} as Parameters<ToolDefinition["execute"]>[1];
    await Promise.resolve(coverage?.execute({ path: SOURCE_FILE }, context)).catch(() => undefined);
    if (this.answer instanceof Error) {
      return { source: "rules", use: { ...USE, source: "rules", reason: this.answer.message } };
    }
    return { source: "model", value: job.parse(this.answer), use: USE };
  }

  askText(): Promise<AgentAnswer<string>> {
    throw new Error("not used");
  }
}

let fork: TempFork;
let world: World;
let agents: FakeAgents;
let server: FakeMcp;
const prompts: { issues: string[]; mutants: string[] } = { issues: [], mutants: [] };

beforeEach(() => {
  fork = new TempFork();
  fork.clone.write("nightaudit.yml", CONFIG);
  world = new World(fork.clone.dir, fork.origin);
  agents = new FakeAgents();
  server = new FakeMcp();
  for (const name of ["show_rule", "get_file_coverage_details", "get_duplications", "search_sonar_issues_in_projects"]) {
    server.tools.set(name, { content: [{ type: "text", text: `${name} text` }] });
  }
  prompts.issues = [];
  prompts.mutants = [];
  const work = world.tirion;
  world.tirion = (request, prompt, call) => {
    (prompt.includes("kill the surviving mutants") ? prompts.mutants : prompts.issues).push(prompt);
    return work(request, prompt, call);
  };
});
afterEach(() => {
  fork.remove();
});

/** Merges a commit with a surviving mutant on line 1 and an issue on line 2, and audits it. */
async function audit(): Promise<string> {
  fork.pushToOrigin(SOURCE_FILE, "weak\nfine smell\n");
  const sha = fork.clone.run("rev-parse", "HEAD");
  expect(await world.run()).toEqual({ code: 0, err: [] });
  expect(world.ledger.parked()).toEqual([]);
  expect(world.ledger.status(`${sha}:gatekeeper`)).toMatchObject({ state: "done" });
  return sha;
}

function analystResult(sha: string): AnalystResult {
  const status = world.ledger.status(`${sha}:analyst`);
  if (status.state !== "done") throw new Error("the Analyst did not finish");
  return status.result as unknown as AnalystResult;
}

/** Today's prompt for the issues, without any brief. */
function plainIssuePrompt(sha: string): string {
  const status = world.ledger.status(`${sha}:intake`);
  if (status.state !== "done") throw new Error("the intake did not finish");
  const { files } = status.result as unknown as IntakeResult;
  return fixIssuesPrompt({ issues: analystResult(sha).issues, files });
}

function connectMcp(): void {
  world.sonarMcp = () => sonarMcpClient({ token: "fake-user-token", organization: "acme", fetch: server.fetch });
}

describe("the Analyst's brief", () => {
  it("reaches Tirion as advice for the issues and the mutants", async () => {
    world.agents = agents;
    connectMcp();
    const sha = await audit();
    expect(agents.jobs).toHaveLength(1);
    expect(prompts.issues).toHaveLength(1);
    expect(prompts.issues[0]).toContain('- Summary: "The smell on line 2 matters most"');
    expect(prompts.issues[0]).toContain('approach: "remove the word"');
    expect(prompts.mutants[0]).toContain('- No test covers "src/price.ts" line 1: "nothing tests weak"');
    expect(prompts.mutants[0]).toContain("- The analyst read SonarQube: get_file_coverage_details (1).");
    const brief: AnalystBrief | undefined = analystResult(sha).brief;
    expect(brief?.testGaps).toHaveLength(1);
    expect(brief?.sonarCalls).toMatchObject([{ tool: "sonar_coverage", path: SOURCE_FILE, answered: true }]);
    expect(analystResult(sha).agents).toEqual([USE]);
    expect(server.closed).toBe(true);
  });

  it("is left to the fixed rules when the agent fails, and the commit goes on", async () => {
    world.agents = agents;
    agents.answer = new Error("the model refused");
    const sha = await audit();
    expect(prompts.issues).toEqual([plainIssuePrompt(sha)]);
    expect(prompts.mutants[0]).not.toContain("Analyst notes");
    const { brief, agents: used } = analystResult(sha);
    expect(brief?.use).toMatchObject({ source: "rules", reason: expect.stringContaining("the model refused") as string });
    expect(used).toEqual([brief?.use]);
    expect(world.lines.some((line) => line.includes("the fixed rules decide: the model refused"))).toBe(true);
  });

  it("comes from the model without test gaps when only the MCP server fails", async () => {
    world.agents = agents;
    server.status = 500;
    connectMcp();
    const sha = await audit();
    const brief = analystResult(sha).brief;
    expect(brief?.use.source).toBe("model");
    expect(brief?.use.reason).toContain("without the SonarQube MCP server");
    expect(brief?.testGaps).toEqual([]);
    expect(prompts.issues[0]).toContain("The smell on line 2 matters most");
    expect(prompts.mutants[0]).not.toContain("No test covers");
  });

  it("is not asked for without agents", async () => {
    const sha = await audit();
    expect(analystResult(sha)).not.toHaveProperty("brief");
    expect(analystResult(sha)).not.toHaveProperty("agents");
    expect(prompts.issues).toEqual([plainIssuePrompt(sha)]);
  });

  it("is not asked for when the commit changes only tests and has no issue", async () => {
    world.agents = agents;
    // Otherwise the test file is out of scope, and the Analyst has no files at all.
    fork.clone.write("nightaudit.yml", `${CONFIG}scope:\n  include: ["src/**", "test/**"]\n`);
    // The fake SonarQube reads the source file of `main`.
    fork.pushToOrigin(SOURCE_FILE, "fine\n");
    await world.run();
    agents.jobs.length = 0;
    fork.pushToOrigin("test/old.test.ts", "old\n");
    const sha = fork.clone.run("rev-parse", "HEAD");
    expect(await world.run()).toEqual({ code: 0, err: [] });
    expect(world.ledger.status(`${sha}:analyst`)).toMatchObject({ state: "done", result: { issues: [] } });
    expect(analystResult(sha)).not.toHaveProperty("brief");
    expect(agents.jobs).toEqual([]);
  });
});
