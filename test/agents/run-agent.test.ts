import { InMemoryTraceSink, type JsonObject, type JsonValue, type ToolDefinition } from "@future-agi/omega-core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { askAgent, createAgents, type AgentJob, type AgentRunner, type AgentsOptions } from "../../src/agents/run-agent.ts";
import { parseConfig } from "../../src/config/schema.ts";
import { FakeClock } from "../replay/fork.ts";
import { FakeClaude, success, TOKENS, type FakeReply } from "./fake-claude.ts";

const MINIMAL = { repo: "acme/shop", sonar: { organization: "acme", projectKey: "acme_shop" } };
const SCHEMA: JsonObject = { type: "object", properties: { ok: { type: "boolean" } }, required: ["ok"] };
const BUSY: FakeReply = { ...success({ is_error: true, api_error_status: 429, result: "session limit" }), exit: 1 };
const GOOD = success({ structured_output: { ok: true } });

const JOB: AgentJob<boolean> = {
  name: "triage",
  commit: "0123456789abcdef",
  instructions: "Look at the code.",
  input: "const a = 1;",
  schema: SCHEMA,
  parse: (value: JsonValue) => (value as { ok: boolean }).ok,
};

let claude: FakeClaude;
let clock: FakeClock;

beforeEach(() => {
  claude = new FakeClaude();
  clock = new FakeClock();
});

afterEach(() => {
  claude.remove();
});

function agents(options: Partial<AgentsOptions> = {}): AgentRunner {
  const { agents: config } = parseConfig({ ...MINIMAL, agents: { model: "claude-plan", timeoutSec: 20 } });
  const runner = createAgents({ config, executable: claude.executable, clock, env: {}, ...options });
  if (runner === undefined) throw new Error("there are no agents");
  return runner;
}

describe("ask", () => {
  it("returns the parsed answer and what it used", async () => {
    claude.reply(GOOD);
    const trace = new InMemoryTraceSink();
    expect(await agents({ trace }).ask(JOB)).toEqual({
      source: "model",
      value: true,
      use: { name: "triage", source: "model", calls: 1, tokens: TOKENS },
    });
    const [call] = claude.calls;
    expect(call?.args[(call.args.indexOf("--system-prompt")) + 1]).toContain("Look at the code.");
    expect(JSON.parse(call?.args.at(-1) ?? "")).toEqual(SCHEMA);
    expect(call?.stdin).toContain("const a = 1;");
    expect(JSON.stringify(trace)).toContain("triage-0123456");
  });

  it("lets the model repair a wrong answer once", async () => {
    claude.reply(success({ structured_output: { ok: "yes" } }), GOOD);
    expect(await agents().ask(JOB)).toMatchObject({ value: true, use: { calls: 2, tokens: 2 * TOKENS } });

    const wrong = success({ structured_output: {} });
    claude.reply(wrong, wrong, GOOD);
    const answer = await agents().ask(JOB);
    expect(answer).toMatchObject({ source: "rules", use: { source: "rules", calls: 2, tokens: 2 * TOKENS } });
    expect(answer.use.reason).not.toBe("");
  });

  it("tries again after a minute when the provider is busy", async () => {
    claude.reply(BUSY, GOOD);
    expect(await agents().ask(JOB)).toMatchObject({ source: "model", use: { calls: 2 } });
    expect(clock.sleeps).toEqual([60_000]);
  });

  it("gives up when the provider is still busy", async () => {
    claude.reply(BUSY, BUSY, GOOD);
    const answer = await agents().ask(JOB);
    expect(answer).toMatchObject({ source: "rules", use: { calls: 2, reason: expect.stringContaining("API status 429") as string } });
    expect(clock.sleeps).toEqual([60_000]);
  });

  it.each<[name: string, reply: FakeReply, reason: string]>([
    ["an exit code", { exit: 1, stderr: "not logged in" }, "not logged in"],
    // Omega would repeat this one by itself.
    ["a server error", { ...success({ is_error: true, api_error_status: 503 }), exit: 1, stderr: "HTTP 503 service unavailable" }, "API status 503"],
    ["bad JSON", { result: "hello" }, "JSON object"],
  ])("does not repeat %s", async (_name, reply, reason) => {
    claude.reply(reply, GOOD);
    const answer = await agents().ask(JOB);
    expect(answer).toMatchObject({ source: "rules", use: { calls: 1, reason: expect.stringContaining(reason) as string } });
    expect(clock.sleeps).toEqual([]);
  });

  it("gives rules when the check of the answer fails", async () => {
    claude.reply(GOOD);
    const parse = (): never => {
      throw new Error("an unknown mutant");
    };
    expect(await agents().ask({ ...JOB, parse })).toMatchObject({ source: "rules", use: { calls: 1, reason: "an unknown mutant" } });
  });

  it("gives rules when the time of the job is up", async () => {
    claude.reply({ hang: true });
    const answer = await agents().ask({ ...JOB, timeoutMs: 1000 });
    expect(answer).toMatchObject({ source: "rules", use: { calls: 1 } });
  });

  it("runs the tools of a job and gives their results to the model", async () => {
    const look: ToolDefinition = { name: "look", description: "Looks", inputSchema: { type: "object" }, execute: () => Promise.resolve("line 3") };
    const call = success({ structured_output: { action: "call_tool", tool: "look", argumentsJson: "{}" } });
    claude.reply(call, success({ structured_output: { action: "answer", answer: { ok: true } } }));
    const answer = await agents().ask({ ...JOB, tools: [look], maxTurns: 3 });
    expect(answer).toMatchObject({ source: "model", value: true, use: { calls: 2, tokens: 2 * TOKENS } });
    expect(claude.calls[1]?.stdin).toContain("line 3");
  });

  it("removes secrets from the reason", async () => {
    claude.reply(GOOD);
    const parse = (): never => {
      throw new Error("token ghp_abcdefghijklmnop");
    };
    expect((await agents().ask({ ...JOB, parse })).use.reason).not.toContain("ghp_");
  });
});

describe("the guardrail no-secrets", () => {
  // Built at run time, so that no scanner takes the fixture for a real token.
  const TOKEN = ["ghp", "abcdefghijklmnopqrstuvwxyzABCDEFGHIJ"].join("_");
  const NOTE_SCHEMA: JsonObject = { type: "object", properties: { note: { type: "string" } }, required: ["note"] };
  const NOTE_JOB: AgentJob<string> = { ...JOB, schema: NOTE_SCHEMA, parse: (value: JsonValue) => (value as { note: string }).note };
  const BLOCKED = { source: "rules", use: { source: "rules", guardrail: "no-secrets", reason: "guardrail no-secrets blocked the triage agent" } };

  it("blocks an answer with a token, and the fixed rules decide", async () => {
    expect(TOKEN).toHaveLength(40);
    claude.reply(success({ structured_output: { note: `use ${TOKEN}` } }), GOOD);
    const answer = await agents().ask(NOTE_JOB);
    expect(answer).toMatchObject({ ...BLOCKED, use: { ...BLOCKED.use, calls: 1 } });
    expect(JSON.stringify(answer)).not.toContain(TOKEN);
  });

  it("blocks a text answer with a token", async () => {
    claude.reply(success({ result: `the token is ${TOKEN}` }));
    const answer = await agents().askText({ name: "reviewer", commit: JOB.commit, prompt: "Review." });
    expect(answer).toMatchObject({ source: "rules", use: { guardrail: "no-secrets", reason: "guardrail no-secrets blocked the reviewer agent" } });
  });

  it("blocks a token in the input before the model is called", async () => {
    claude.reply(GOOD);
    expect(await agents().ask({ ...JOB, input: `const key = "${TOKEN}";` })).toMatchObject({ ...BLOCKED, use: { ...BLOCKED.use, calls: 0 } });
    expect(claude.calls).toEqual([]);
  });

  it("passes a clean answer", async () => {
    claude.reply(success({ structured_output: { note: "all good" } }));
    const answer = await agents().ask(NOTE_JOB);
    expect(answer).toMatchObject({ source: "model", value: "all good" });
    expect(answer.use.guardrail).toBeUndefined();
  });
});

describe("the limit of model calls", () => {
  const LIMIT_REASON = "the limit of 12 model calls for this commit is reached";

  it("starts no process for the 13th call of one commit, but another commit can still call", async () => {
    claude.reply(...Array.from({ length: 14 }, () => GOOD));
    const runner = agents();
    for (let index = 0; index < 12; index += 1) expect(await runner.ask(JOB)).toMatchObject({ source: "model" });
    expect(await runner.ask(JOB)).toEqual({
      source: "rules",
      use: { name: "triage", source: "rules", calls: 0, tokens: 0, reason: LIMIT_REASON },
    });
    expect(claude.calls).toHaveLength(12);
    expect(await runner.ask({ ...JOB, commit: "fedcba9876543210" })).toMatchObject({ source: "model", use: { calls: 1 } });
    expect(claude.calls).toHaveLength(13);
  });

  it("counts repairs and stops inside a job", async () => {
    const wrong = success({ structured_output: { ok: "yes" } });
    claude.reply(...Array.from({ length: 11 }, () => GOOD), wrong, GOOD);
    const runner = agents();
    for (let index = 0; index < 11; index += 1) await runner.ask(JOB);
    expect(await runner.ask(JOB)).toMatchObject({ source: "rules", use: { calls: 1, reason: LIMIT_REASON } });
    expect(claude.calls).toHaveLength(12);
  });

  it("counts the second try after a busy answer, and does not wait for a try it cannot make", async () => {
    const { agents: config } = parseConfig({ ...MINIMAL, agents: { model: "claude-plan", maxCallsPerCommit: 1 } });
    claude.reply(BUSY, GOOD);
    const answer = await agents({ config }).ask(JOB);
    expect(answer).toMatchObject({ source: "rules", use: { calls: 1, reason: "the limit of 1 model calls for this commit is reached" } });
    expect(clock.sleeps).toEqual([]);
    expect(claude.calls).toHaveLength(1);
  });
});

describe("askText", () => {
  const job = { name: "note", commit: JOB.commit, prompt: "Say hello." };

  it("returns the text", async () => {
    claude.reply(success({ result: "Hello" }));
    expect(await agents().askText(job)).toEqual({
      source: "model",
      value: "Hello",
      use: { name: "note", source: "model", calls: 1, tokens: TOKENS },
    });
    expect(claude.calls[0]?.args).not.toContain("--json-schema");
    expect(claude.calls[0]?.stdin).toContain("Say hello.");
  });

  it("gives rules for an empty answer", async () => {
    claude.reply(success({ result: " " }), success({ result: " " }));
    expect(await agents().askText(job)).toMatchObject({ source: "rules" });
  });
});

describe("without a model", () => {
  it("creates no agents and starts nothing", async () => {
    const runner = createAgents({ config: parseConfig(MINIMAL).agents, executable: claude.executable });
    expect(runner).toBeUndefined();
    expect(await askAgent(runner, JOB)).toEqual({
      source: "rules",
      use: { name: "triage", source: "rules", calls: 0, tokens: 0, reason: "agents.model is none" },
    });
    expect(claude.calls).toEqual([]);
  });

  it("asks the agents when there are some", async () => {
    claude.reply(GOOD);
    expect(await askAgent(agents(), JOB)).toMatchObject({ source: "model", value: true });
  });
});
