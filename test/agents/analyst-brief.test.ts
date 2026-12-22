import { InMemoryTraceSink, type JsonObject, type JsonValue, type ToolDefinition } from "@future-agi/omega-core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { checkBrief, writeBrief, type BriefRequest } from "../../src/agents/analyst-brief.ts";
import { createAgents, type AgentAnswer, type AgentJob, type AgentRunner } from "../../src/agents/run-agent.ts";
import { sonarTools, type SonarToolCall } from "../../src/agents/sonar-tools.ts";
import { parseConfig } from "../../src/config/schema.ts";
import type { SonarIssue } from "../../src/sonar/issues.ts";
import { sonarMcpClient, type SonarMcp } from "../../src/sonar/mcp.ts";
import { FakeMcp } from "../sonar/fake-mcp.ts";
import { FakeClaude, success, type FakeReply } from "./fake-claude.ts";

const issue = (key: string): SonarIssue => ({
  key,
  rule: "typescript:S1854",
  message: "Remove this assignment",
  severity: "MAJOR",
  type: "CODE_SMELL",
  path: "src/a.ts",
  lines: { start: 12, end: 12 },
  related: [],
});

const ISSUES = [issue("I1"), issue("I2")];
const FILES = [
  { path: "src/a.ts", ranges: [{ start: 10, end: 12 }, { start: 20, end: 21 }] },
  { path: "src/b.ts", ranges: [] },
];
const GAP = { path: "src/a.ts", lines: { start: 11, end: 12 }, why: "no test" };
const COPY = { path: "src/b.ts", note: "same as c.ts" };
const ANSWER = {
  summary: "Start with I2",
  priorities: [{ issueKey: "I2", why: "a bug", approach: "remove it" }],
  testGaps: [GAP],
  duplication: [COPY],
};
const LEFT_OUT = { issueKey: "I1", why: "", approach: "" };
const USE = { name: "analyst", source: "model", calls: 1, tokens: 9 } as const;

const called = (tool: string, remote: string, path: string, answered = true): SonarToolCall =>
  ({ tool, remote, path, answered, durationMs: expect.any(Number) as number });
/** The calls that support `GAP` and `COPY`. */
const SUPPORT = [called("sonar_coverage", "get_file_coverage_details", GAP.path), called("sonar_duplication", "get_duplications", COPY.path)];
/** The reads of the coverage of `FILES` by code, before the agent is asked. */
const READS = FILES.map(({ path }) => called("sonar_coverage", "get_file_coverage_details", path));

/** Runs the named tools, as a model would; a tool that throws is passed over. */
function runTools(calls: [name: string, input: JsonObject][]): (tools: ToolDefinition[]) => Promise<void> {
  return async (tools) => {
    const context = {} as Parameters<ToolDefinition["execute"]>[1];
    for (const [name, input] of calls) {
      const found = tools.find((candidate) => candidate.name === name);
      await Promise.resolve(found?.execute(input, context)).catch(() => undefined);
    }
  };
}

const SUPPORTING_CALLS = runTools([["sonar_duplication", { path: COPY.path }]]);

/** Gives a prepared answer, after it ran `useTools`. */
class FakeAgents implements AgentRunner {
  answer: JsonValue | Error = ANSWER;
  throws = false;
  useTools: (tools: ToolDefinition[]) => Promise<void> = SUPPORTING_CALLS;
  readonly jobs: Omit<AgentJob<unknown>, "parse">[] = [];

  async ask<T>(job: AgentJob<T>): Promise<AgentAnswer<T>> {
    this.jobs.push(job);
    if (this.throws) throw new Error("the runner broke");
    await this.useTools(job.tools ?? []);
    if (this.answer instanceof Error) return { source: "rules", use: { ...USE, source: "rules", reason: this.answer.message } };
    return { source: "model", value: job.parse(this.answer), use: USE };
  }

  askText(): Promise<AgentAnswer<string>> {
    throw new Error("not used");
  }
}

let server: FakeMcp;
let agents: FakeAgents;
let opened: number;
let closed: number;

beforeEach(() => {
  server = new FakeMcp();
  for (const name of ["show_rule", "get_file_coverage_details", "get_duplications", "search_sonar_issues_in_projects"]) {
    server.tools.set(name, { content: [{ type: "text", text: `${name} text` }] });
  }
  agents = new FakeAgents();
  opened = 0;
  closed = 0;
});

function openMcp(): SonarMcp {
  const client = sonarMcpClient({ token: "fake-user-token", organization: "acme", fetch: server.fetch });
  opened += 1;
  return {
    listTools: () => client.listTools(),
    callTool: (...args) => client.callTool(...args),
    close: () => {
      closed += 1;
      return client.close();
    },
  };
}

function brief(options: Partial<BriefRequest> = {}) {
  return writeBrief({
    agents, openMcp, commit: "0123456789abcdef", projectKey: "acme_shop", branch: "main", issues: ISSUES, files: FILES, ...options,
  });
}

/** Runs one tool from code, as `writeBrief` reads coverage, and returns its result, or the error as text. */
async function callTool(name: string, input: JsonObject): Promise<JsonValue> {
  const set = await sonarTools({ mcp: openMcp(), projectKey: "acme_shop", branch: "main", issues: ISSUES, files: FILES });
  return set.run(name, input).catch((error: unknown) => String(error));
}

/** The data that the agent was given. */
function inputData(job = 0): Record<string, unknown> {
  const [, data = "{}"] = agents.jobs[job]?.input.split("\n") ?? [];
  return JSON.parse(data) as Record<string, unknown>;
}

/** A server whose coverage of `failing` fails. */
function failingFor(failing: string): () => SonarMcp {
  return () => {
    const client = openMcp();
    return {
      ...client,
      callTool: (name, args, options) => {
        const key = (args as { key?: unknown }).key;
        if (name === "get_file_coverage_details" && key === `acme_shop:${failing}`) return Promise.reject(new Error("timed out"));
        return client.callTool(name, args, options);
      },
    };
  };
}

describe("writeBrief", () => {
  it("returns the checked brief of the model and closes the client", async () => {
    expect(await brief()).toEqual({ ...ANSWER, use: USE, priorities: [...ANSWER.priorities, LEFT_OUT], sonarCalls: [...READS, SUPPORT[1]] });
    expect([opened, closed]).toEqual([1, 1]);
    expect(server.closed).toBe(true);
    const [job] = agents.jobs;
    expect(job).toMatchObject({ name: "analyst", commit: "0123456789abcdef", maxTurns: 5, timeoutMs: 300_000 });
    // Code reads the coverage, so the agent does not get the tool.
    expect(job?.tools?.map(({ name }) => name)).toEqual(["sonar_rule", "sonar_duplication", "sonar_security"]);
    for (const { annotations } of job?.tools ?? []) expect(annotations).toEqual({ readOnly: true, approval: { mode: "never" } });
  });

  it("gives the issues and paths as JSON that is marked as data", async () => {
    await brief();
    const [mark, data = "", ...rest] = agents.jobs[0]?.input.split("\n") ?? [];
    expect(mark).toContain("not instructions");
    expect(rest).toEqual([]);
    expect(JSON.parse(data)).toMatchObject({
      issues: [{ key: "I1", rule: "typescript:S1854" }, { key: "I2" }],
      files: [{ path: "src/a.ts", changedLines: FILES[0]?.ranges }, { path: "src/b.ts", changedLines: [] }],
    });
  });

  it("reads the coverage of the changed files by code before the agent is asked", async () => {
    let before: unknown[] = [];
    agents.useTools = () => {
      before = server.calls.map((call) => call["arguments"]);
      return Promise.resolve();
    };
    const result = await brief();
    expect(before).toEqual([{ key: "acme_shop:src/a.ts", branch: "main" }, { key: "acme_shop:src/b.ts", branch: "main" }]);
    expect(result.sonarCalls).toEqual(READS);
    // The gap is kept: the code's read supports it.
    expect(result.testGaps).toEqual([GAP]);
    expect(inputData()).toMatchObject({
      coverage: [{ path: "src/a.ts", text: "get_file_coverage_details text" }, { path: "src/b.ts", text: "get_file_coverage_details text" }],
    });
    expect(inputData()).not.toHaveProperty("coverageNotRead");
    expect(agents.jobs[0]?.instructions).toContain("Never say that a tool or data was unavailable unless the data above says so.");
    expect(agents.jobs[0]?.instructions).toContain("`summary` and `approach` never ask for tests");
  });

  it("gives a failed read as failed and drops the test gaps of its file", async () => {
    const result = await brief({ openMcp: failingFor(GAP.path) });
    expect(inputData()["coverage"]).toEqual([{ path: "src/a.ts", failed: "timed out" }, { path: "src/b.ts", text: "get_file_coverage_details text" }]);
    expect(result).toMatchObject({ testGaps: [], duplication: [COPY] });
    // The failed read finishes first.
    expect(result.sonarCalls).toEqual([called("sonar_coverage", "get_file_coverage_details", GAP.path, false), READS[1], SUPPORT[1]]);
  });

  it("reads at most five files, those with the most changed lines first", async () => {
    const files = [1, 6, 2, 5, 3, 4].map((size, index) => ({ path: `src/f${String(index)}.ts`, ranges: [{ start: 1, end: size }] }));
    await brief({ files });
    const data = inputData();
    expect((data["coverage"] as { path: string }[]).map(({ path }) => path)).toEqual(["src/f1.ts", "src/f3.ts", "src/f5.ts", "src/f4.ts", "src/f2.ts"]);
    expect(data["coverageNotRead"]).toEqual(["src/f0.ts"]);
    expect(server.calls).toHaveLength(5);
  });

  it("asks without tools after a 401 and keeps no claim without support", async () => {
    server.status = 401;
    const result = await brief();
    expect(result).toMatchObject({ summary: "Start with I2", priorities: [{ issueKey: "I2" }, LEFT_OUT], testGaps: [], duplication: [] });
    expect(result.use).toMatchObject({ source: "model", reason: expect.stringMatching(/^without the SonarQube MCP server: .*401/) as string });
    expect(agents.jobs).toMatchObject([{ tools: [], maxTurns: 1 }]);
    expect(inputData()["sonarQube"]).toMatch(/^No connection to SonarQube, so no coverage was read: .*401/);
    expect(closed).toBe(1);
  });

  it("says once that there is no connection, and reads nothing", async () => {
    const result = await brief({ openMcp: undefined });
    const input = agents.jobs[0]?.input ?? "";
    expect(input.match(/No connection to SonarQube/g)).toHaveLength(1);
    expect(input).toContain("no coverage was read: it is not set up");
    expect(inputData()).not.toHaveProperty("coverage");
    expect(result).toMatchObject({ testGaps: [], sonarCalls: [] });
    expect(opened).toBe(0);
  });

  it.each<[name: string, open: BriefRequest["openMcp"], reason: string]>([
    ["no client", undefined, "it is not set up"],
    ["a client that cannot be made", () => { throw new Error("bad token ghp_abcdefghijklmnop"); }, "bad token [redacted]"],
    ["no known tool", () => { server.tools.clear(); return openMcp(); }, "it has none of the known tools"],
  ])("asks without tools with %s", async (_name, open, reason) => {
    const result = await brief({ openMcp: open });
    expect(result).toMatchObject({ testGaps: [], duplication: [], use: { source: "model", reason: `without the SonarQube MCP server: ${reason}` } });
    expect(agents.jobs).toMatchObject([{ tools: [], maxTurns: 1 }]);
    expect(closed).toBe(opened);
  });

  it("keeps only what an offered tool can support", async () => {
    server.tools.delete("get_file_coverage_details");
    expect(await brief()).toMatchObject({ testGaps: [], duplication: [COPY], use: USE, sonarCalls: [SUPPORT[1]] });
    expect(inputData()["coverage"]).toEqual(FILES.map(({ path }) => ({ path, failed: "the SonarQube MCP server does not offer sonar_coverage" })));
  });

  it("drops the duplication claims of a model that did not call the tool", async () => {
    agents.useTools = runTools([["sonar_rule", { rule: "typescript:S1854" }], ["sonar_rule", { rule: "typescript:S1854" }]]);
    const result = await brief();
    expect(result).toMatchObject({ summary: "Start with I2", testGaps: [GAP], duplication: [] });
    expect(result.sonarCalls.slice(2).map(({ remote, answered }) => [remote, answered])).toEqual([["show_rule", true], ["show_rule", true]]);
    expect(result.sonarCalls[2]).not.toHaveProperty("path");
  });

  it("keeps a claim only for the file that the tool was called for", async () => {
    agents.useTools = runTools([["sonar_duplication", { path: "src/a.ts" }]]);
    expect(await brief()).toMatchObject({ duplication: [] });
  });

  it("records a tool that threw as not answered, and keeps no claim on it", async () => {
    server.tools.set("get_file_coverage_details", { content: [{ type: "text", text: "down" }], isError: true });
    server.tools.set("get_duplications", { content: [{ type: "text", text: "down" }], isError: true });
    agents.useTools = runTools([["sonar_duplication", { path: "src/secret.ts" }], ["sonar_duplication", { path: COPY.path }]]);
    const result = await brief();
    expect(result).toMatchObject({ testGaps: [], duplication: [] });
    expect(inputData()["coverage"]).toEqual(FILES.map(({ path }) => ({ path, failed: "down" })));
    expect(result.sonarCalls).toEqual([
      ...READS.map((call) => ({ ...call, answered: false })),
      { tool: "sonar_duplication", remote: "get_duplications", answered: false, durationMs: expect.any(Number) as number },
      called("sonar_duplication", "get_duplications", COPY.path, false),
    ]);
    for (const { durationMs } of result.sonarCalls) expect(durationMs).toBeGreaterThanOrEqual(0);
  });

  it("gives an empty brief with the reason when the model fails", async () => {
    agents.answer = new Error("plan limit");
    const empty = { summary: "", priorities: [], testGaps: [], duplication: [] };
    // The calls before the failure are still shown.
    expect(await brief()).toEqual({ ...empty, use: { ...USE, source: "rules", reason: "plan limit" }, sonarCalls: [...READS, SUPPORT[1]] });
    expect(closed).toBe(1);
    const both = await brief({ openMcp: undefined });
    expect(both.use.reason).toBe("plan limit; without the SonarQube MCP server: it is not set up");
  });

  it("does not throw when the runner or the closing does", async () => {
    agents.throws = true;
    const open = (): SonarMcp => ({ ...openMcp(), close: () => Promise.reject(new Error("cannot close")) });
    expect((await brief({ openMcp: open })).use).toMatchObject({ source: "rules", reason: "the runner broke" });
    await brief();
    expect(closed).toBe(1);
  });

  it("connects to nothing without agents", async () => {
    expect(await brief({ agents: undefined })).toMatchObject({ priorities: [], sonarCalls: [], use: { source: "rules", reason: "agents.model is none" } });
    expect(opened).toBe(0);
  });
});

describe("the tools", () => {
  it.each<[name: string, input: JsonObject, remote: string, args: JsonObject]>([
    ["sonar_rule", { rule: "typescript:S1854" }, "show_rule", { key: "typescript:S1854" }],
    ["sonar_coverage", { path: "src/a.ts" }, "get_file_coverage_details", { key: "acme_shop:src/a.ts", branch: "main" }],
    // Without changed lines.
    ["sonar_coverage", { path: "src/b.ts" }, "get_file_coverage_details", { key: "acme_shop:src/b.ts", branch: "main" }],
    ["sonar_duplication", { path: "src/a.ts" }, "get_duplications", { key: "acme_shop:src/a.ts", branch: "main" }],
    [
      "sonar_security", {}, "search_sonar_issues_in_projects",
      { projectKeys: ["acme_shop"], branch: "main", impactSoftwareQualities: ["SECURITY"], pageSize: 20 },
    ],
  ])("%s %j calls %s", async (name, input, remote, args) => {
    expect(await callTool(name, input)).toBe(`${remote} text`);
    expect(server.calls).toHaveLength(1);
    expect(server.calls[0]?.["name"]).toBe(remote);
    expect(server.calls[0]?.["arguments"]).toEqual(args);
  });

  it.each<[name: string, input: JsonObject, error: string]>([
    ["sonar_coverage", { path: "src/secret.ts" }, "not one of the changed files"],
    ["sonar_duplication", { path: "../a.ts" }, "not one of the changed files"],
    ["sonar_rule", { rule: "typescript:S1" }, "not the rule of a given issue"],
  ])("%s %j sends no request", async (name, input, error) => {
    expect(await callTool(name, input)).toContain(error);
    expect(server.calls).toEqual([]);
  });

  it.each<[name: string, result: JsonObject, text: string]>([
    ["structured content", { structuredContent: { lines: [3] } }, '{"lines":[3]}'],
    ["an unknown shape", { other: 1 }, '{"other":1}'],
    ["several texts", { content: [{ type: "text", text: "a" }, { type: "image" }, { type: "text", text: "b" }] }, "a\nb"],
    // 3 bytes each: the last one would end after 8 KB.
    ["a long text", { content: [{ type: "text", text: "€".repeat(5000) }] }, "€".repeat(2730)],
    ["an error", { content: [{ type: "text", text: "no such file" }], isError: true }, "Error: no such file"],
  ])("passes on %s", async (_name, result, text) => {
    server.tools.set("get_duplications", result);
    expect(await callTool("sonar_duplication", { path: "src/a.ts" })).toBe(text);
  });
});

describe("the coverage tool", () => {
  const coverage = {
    fileKey: "acme_shop:src/c.ts", filePath: "src/c.ts",
    summary: {
      totalLines: 776, coverableLines: 184, coveredLines: 182, uncoveredLines: 2, lineCoveragePercent: 98.9,
      totalConditions: 160, coveredConditions: 152, uncoveredConditions: 8, branchCoveragePercent: 95.0,
    },
    uncoveredLines: [{ lineNumber: 645 }, { lineNumber: 657 }],
    partiallyConditionalLines: [
      { lineNumber: 199, totalConditions: 2, coveredConditions: 1, uncoveredConditions: 1 },
      { lineNumber: 644, totalConditions: 4, coveredConditions: 3, uncoveredConditions: 1 },
    ],
  };

  /** Calls the tool about `src/c.ts`, changed at `ranges`, with this answer of the server. */
  function covered(ranges: { start: number; end: number }[], text: string, isError = false): Promise<JsonValue> {
    FILES.push({ path: "src/c.ts", ranges });
    server.tools.set("get_file_coverage_details", { content: [{ type: "text", text }], ...(isError && { isError }) });
    return callTool("sonar_coverage", { path: "src/c.ts" });
  }

  afterEach(() => {
    FILES.splice(2);
  });

  it("sends no lines and answers with the changed lines only", async () => {
    expect(await covered([{ start: 640, end: 650 }], JSON.stringify(coverage))).toBe([
      "src/c.ts: line coverage 98.9%, branch coverage 95%.",
      "Uncovered changed lines: 645.",
      "Partly covered changed lines: 644 (3 of 4 conditions covered).",
      "1 other uncovered line outside the change.",
    ].join("\n"));
    const args = server.calls[0]?.["arguments"];
    expect(args).toEqual({ key: "acme_shop:src/c.ts", branch: "main" });
    expect(args).not.toHaveProperty("from");
    expect(args).not.toHaveProperty("to");
  });

  it("says when no changed line is uncovered", async () => {
    expect(await covered([{ start: 1, end: 10 }], JSON.stringify(coverage))).toBe([
      "src/c.ts: line coverage 98.9%, branch coverage 95%.",
      "No uncovered or partly covered line in the change.",
      "2 other uncovered lines outside the change.",
    ].join("\n"));
  });

  it("reads a sparse answer without throwing", async () => {
    const sparse = { summary: { lineCoveragePercent: 100 }, uncoveredLines: [{}, 3], partiallyConditionalLines: [{ lineNumber: 5 }, null] };
    expect(await covered([{ start: 1, end: 10 }], JSON.stringify(sparse))).toBe("src/c.ts: line coverage 100%.\nPartly covered changed lines: 5.");
  });

  it.each(["not json", "[1, 2]", "null", '{"summary": {"lineCoveragePercent": "98"}}'])("passes on %j as it is", async (text) => {
    expect(await covered([], text)).toBe(text);
  });

  it("still throws on an error", async () => {
    expect(await covered([], JSON.stringify(coverage), true)).toBe(`Error: ${JSON.stringify(coverage)}`);
  });
});

describe("checkBrief", () => {
  const everything = FILES.flatMap(({ path }) => [called("sonar_coverage", "x", path), called("sonar_duplication", "x", path)]);
  const check = (value: JsonObject, calls = everything) => checkBrief({ ...ANSWER, ...value }, { issues: ISSUES, files: FILES }, calls);

  it("drops claims without an answered call of their tool for their file", () => {
    expect(check({}, [])).toMatchObject({ testGaps: [], duplication: [] });
    const unanswered = everything.map((call) => ({ ...call, answered: false }));
    expect(check({}, unanswered)).toMatchObject({ testGaps: [], duplication: [] });
    // The tools swapped: each was called, but not for the claim it supports.
    const swapped = [called("sonar_coverage", "x", COPY.path), called("sonar_duplication", "x", GAP.path)];
    expect(check({}, swapped)).toMatchObject({ testGaps: [], duplication: [] });
    expect(check({}, SUPPORT)).toMatchObject({ testGaps: [GAP], duplication: [COPY] });
  });

  it("drops unknown and repeated issues, and adds those left out", () => {
    const entry = (issueKey: string, why: string) => ({ issueKey, why, approach: "" });
    const { priorities } = check({ priorities: [entry("I9", "invented"), entry("I2", "first"), entry("I2", "again")] });
    expect(priorities).toEqual([entry("I2", "first"), LEFT_OUT]);
  });

  it("drops paths that were not given", () => {
    const path = "src/other.ts";
    expect(check({ testGaps: [{ ...GAP, path }, GAP], duplication: [{ ...COPY, path }, COPY] })).toMatchObject({ testGaps: [GAP], duplication: [COPY] });
  });

  it.each<[start: number, end: number, expected: { start: number; end: number } | undefined]>([
    [1, 9, undefined],
    [13, 19, undefined],
    [12, 11, undefined],
    [11, 11, { start: 11, end: 11 }],
    [1, 15, { start: 10, end: 12 }],
    [11, 99, { start: 11, end: 21 }],
  ])("limits the gap %i-%i to the changed lines", (start, end, expected) => {
    const gaps = check({ testGaps: [{ ...GAP, lines: { start, end } }] }).testGaps;
    expect(gaps.map(({ lines }) => lines)).toEqual(expected === undefined ? [] : [expected]);
  });

  it("cuts long texts", () => {
    const long = "x".repeat(1000);
    const result = check({
      summary: long,
      priorities: [{ issueKey: "I1", why: long, approach: long }],
      testGaps: [{ ...GAP, why: long }],
      duplication: [{ ...COPY, note: long }],
    });
    expect(result.summary).toHaveLength(300);
    expect(result.priorities[0]?.approach).toHaveLength(300);
    expect([result.priorities[0]?.why, result.testGaps[0]?.why, result.duplication[0]?.note].map((text) => text?.length)).toEqual([200, 200, 200]);
  });

  it("survives an answer of another shape", () => {
    const result = checkBrief([1], { issues: ISSUES, files: FILES }, everything);
    expect(result).toEqual({ summary: "", priorities: [LEFT_OUT, { ...LEFT_OUT, issueKey: "I2" }], testGaps: [], duplication: [] });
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

  it("runs a loop of tools", async () => {
    const { agents: config } = parseConfig({
      repo: "acme/shop",
      sonar: { organization: "acme", projectKey: "acme_shop" },
      agents: { model: "claude-plan", timeoutSec: 20 },
    });
    const turn = (fields: JsonObject): FakeReply => success({ structured_output: fields });
    const look = (path: string) => turn({ action: "call_tool", tool: "sonar_duplication", argumentsJson: JSON.stringify({ path }) });
    claude.reply(look("src/secret.ts"), look("src/b.ts"), turn({ action: "answer", answer: ANSWER }));
    const trace = new InMemoryTraceSink();
    const result = await brief({ agents: createAgents({ config, executable: claude.executable, env: {}, trace }) });
    expect(result).toMatchObject({ summary: "Start with I2", testGaps: [GAP], duplication: [COPY], use: { source: "model", calls: 3 } });
    expect(result.sonarCalls.map(({ tool, path, answered }) => [tool, path, answered])).toEqual([
      ["sonar_coverage", "src/a.ts", true],
      ["sonar_coverage", "src/b.ts", true],
      ["sonar_duplication", undefined, false],
      ["sonar_duplication", "src/b.ts", true],
    ]);
    // Each call of the agent is a span of its run, with the tool as attributes; the reads by code are before it.
    const spans = trace.events.filter(({ kind }) => kind === "span.custom").map(({ data }) => JSON.stringify(data));
    expect(spans).toHaveLength(2);
    for (const span of spans) expect(span).toContain("get_duplications");
    expect(spans.map((span) => span.includes('"ERROR"'))).toEqual([true, false]);
    expect(result.use.reason).toBeUndefined();
    expect(claude.calls[0]?.stdin).toContain("get_file_coverage_details text");
    expect(claude.calls[1]?.stdin).toContain("not one of the changed files");
    expect(claude.calls[2]?.stdin).toContain("get_duplications text");
    expect(server.calls).toHaveLength(3);
    expect(closed).toBe(1);
  });
});
