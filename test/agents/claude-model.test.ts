import { existsSync } from "node:fs";
import type { JsonObject, Message, ModelRequest } from "@future-agi/omega-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ClaudeError, claudeModel, type ClaudeModelOptions, type ModelCount } from "../../src/agents/claude-model.ts";
import { createRedactor } from "../../src/report/redact.ts";
import { FakeClaude, success, TOKENS, type FakeReply } from "./fake-claude.ts";

const SCHEMA: JsonObject = { type: "object", properties: { ok: { type: "boolean" } }, required: ["ok"] };
const MESSAGES: Message[] = [
  { role: "system", content: "Be brief." },
  { role: "user", content: "Is it\nfine?" },
  { role: "assistant", content: "Maybe" },
  { role: "system", content: "Answer in JSON." },
  { role: "user", content: [{ type: "text", text: "Decide." }] },
];

let claude: FakeClaude;
let count: ModelCount;

beforeEach(() => {
  claude = new FakeClaude();
  count = { calls: 0, tokens: 0 };
});

afterEach(() => {
  vi.unstubAllEnvs();
  claude.remove();
});

function generate(request: Partial<ModelRequest> = {}, options: Partial<ClaudeModelOptions> = {}) {
  const redact = createRedactor(["very-secret-value"]);
  const model = claudeModel({ executable: claude.executable, model: "sonnet", timeoutSec: 20, env: {}, redact, count, ...options });
  return model.generate({
    // The model does not look at the agent.
    agent: {} as ModelRequest["agent"],
    messages: MESSAGES,
    tools: [],
    modalities: ["text"],
    ...request,
  });
}

const withSchema: Partial<ModelRequest> = { responseFormat: { type: "json_schema", name: "answer", schema: SCHEMA } };

async function failure(reply: FakeReply, request: Partial<ModelRequest> = {}, options: Partial<ClaudeModelOptions> = {}): Promise<ClaudeError> {
  claude.reply(reply);
  const error: unknown = await generate(request, options).catch((reason: unknown) => reason);
  if (!(error instanceof ClaudeError)) throw new Error("expected a ClaudeError", { cause: error });
  return error;
}

describe("claudeModel", () => {
  it("starts claude without tools, settings or a session", async () => {
    claude.reply(success({ result: "Yes" }));
    expect((await generate()).content).toBe("Yes");
    expect(claude.calls).toHaveLength(1);
    expect(claude.calls[0]?.args).toEqual([
      "-p",
      "--output-format", "json",
      "--model", "sonnet",
      "--tools", "",
      "--strict-mcp-config",
      "--setting-sources", "",
      "--disable-slash-commands",
      "--no-session-persistence",
      "--permission-prompts", "none",
      "--effort", "low",
      "--system-prompt", "Be brief.\n\nAnswer in JSON.",
    ]);
  });

  it("gives the other messages as JSON lines", async () => {
    claude.reply(success({}));
    await generate();
    const lines = claude.calls[0]?.stdin.trimEnd().split("\n").map((line) => JSON.parse(line) as unknown);
    expect(lines).toEqual([
      { role: "user", content: "Is it\nfine?" },
      { role: "assistant", content: "Maybe" },
      { role: "user", content: "Decide." },
    ]);
  });

  it("passes the schema on and returns the structured output", async () => {
    claude.reply(success({ result: "ignored", structured_output: { ok: true } }));
    expect((await generate(withSchema)).content).toBe('{"ok":true}');
    expect(claude.calls[0]?.args.slice(-2)).toEqual(["--json-schema", JSON.stringify(SCHEMA)]);
  });

  it("counts cached tokens as input", async () => {
    claude.reply(success({}), success({ usage: undefined }));
    expect((await generate()).usage).toEqual({
      inputTokens: 123,
      outputTokens: 7,
      totalTokens: TOKENS,
      cacheReadInputTokens: 100,
      cacheWriteInputTokens: 20,
    });
    await generate();
    expect(count).toEqual({ calls: 2, tokens: TOKENS });
  });

  it("passes no secret on", async () => {
    const secrets = ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "GITHUB_TOKEN", "SONAR_TOKEN", "NIGHTAUDIT_SLACK_WEBHOOK"];
    for (const name of secrets) vi.stubEnv(name, "very-secret-value");
    claude.reply(success({}));
    await generate({}, { env: { ...process.env, LANG: "en_US.UTF-8" } });
    const env = claude.calls[0]?.env ?? {};
    expect(env).toMatchObject({ LANG: "en_US.UTF-8", HOME: process.env["HOME"], PATH: process.env["PATH"] });
    for (const name of secrets) expect(env).not.toHaveProperty(name);
    expect(JSON.stringify(env)).not.toContain("very-secret-value");
  });

  it("runs in an empty directory of its own and removes it", async () => {
    claude.reply(success({}));
    await generate();
    const { cwd = "", files } = claude.calls[0] ?? {};
    expect(cwd).toContain("nightaudit-");
    expect(files).toEqual([]);
    expect(existsSync(cwd)).toBe(false);
  });

  it("refuses tools without starting claude", async () => {
    const tools = [{ name: "look", description: "Looks", inputSchema: {} }];
    await expect(generate({ tools })).rejects.toThrow("cannot call tools yet");
    expect(claude.calls).toEqual([]);
    expect(count.calls).toBe(0);
  });

  it.each<[name: string, reply: FakeReply, request: Partial<ModelRequest>, message: string]>([
    ["an exit code", { exit: 3, stderr: "broken\n" }, {}, "claude ended with exit code 3; broken"],
    ["no output", {}, {}, "claude did not write a JSON object"],
    ["bad JSON", { result: "hello" }, {}, "claude did not write a JSON object"],
    ["JSON that is no object", { result: [1] }, {}, "claude did not write a JSON object"],
    ["is_error", success({ is_error: true, api_error_status: 500 }), {}, "claude reported an error; subtype success; API status 500"],
    ["another subtype", success({ subtype: "error_max_turns" }), {}, "claude reported an error; subtype error_max_turns"],
    ["no structured output", success({ result: "{}" }), withSchema, "claude gave no structured output; subtype success"],
    ["no result", success({ result: undefined }), {}, "claude gave no result; subtype success"],
  ])("fails on %s", async (_name, reply, request, message) => {
    const error = await failure(reply, request);
    expect(error.message).toBe(message);
    expect(error.isBusy).toBe(false);
    expect(count.calls).toBe(1);
  });

  it("fails when claude cannot be started", async () => {
    await expect(generate({}, { executable: `${claude.executable}-missing` })).rejects.toThrow(ClaudeError);
  });

  it("stops a call that takes too long", async () => {
    expect((await failure({ hang: true }, {}, { timeoutSec: 1 })).message).toBe("claude did not answer within 1 s");
  });

  it("stops when the request is aborted", async () => {
    expect((await failure({ hang: true }, { signal: AbortSignal.timeout(1000) })).message).toBe("claude was stopped");
  });

  it("keeps 300 redacted characters of standard error and nothing of the answer", async () => {
    const reply = success({ is_error: true, result: "the answer" });
    const { message } = await failure({ ...reply, exit: 1, stderr: `key very-secret-value ${"x".repeat(500)}` });
    expect(message).toMatch(/; key \[redacted\] x+$/);
    expect(message.split("; ").at(-1)).toHaveLength(300);
    expect(message).not.toContain("the answer");
  });

  it.each<[name: string, reply: FakeReply, expected: boolean]>([
    ["status 429", { ...success({ is_error: true, api_error_status: 429 }), exit: 1 }, true],
    ["a plan limit in the reported error", { ...success({ is_error: true, result: "You've hit your session limit" }), exit: 1 }, true],
    ["a rate limit on standard error", { exit: 1, stderr: "rate limit exceeded" }, true],
    ["the words in an answer of the model", success({ subtype: "other", result: "the code has no rate limit" }), false],
  ])("knows whether claude is busy: %s", async (_name, reply, expected) => {
    const error = await failure(reply);
    expect(error.isBusy).toBe(expected);
    expect(error.message).not.toContain("session limit");
  });
});
