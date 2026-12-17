import {
  CommandSubagentRunner,
  LocalSandbox,
  createShellSubagentProfile,
  type Message,
  type ModelProvider,
  type ModelRequest,
  type ModelResponse,
  type ModelUsage,
} from "@future-agi/omega-core";
import { asRecord, asText, type JsonRecord } from "../adapters/json.ts";
import { withTempDir } from "../adapters/shared.ts";
import type { Env } from "../config/load.ts";
import { REFUSAL } from "../pipeline/failure.ts";

/** The id of the provider, and so the name of the model for Omega's agents. */
export const CLAUDE_PLAN = "claude-plan";

const MAX_STDERR_LENGTH = 300;

/** What the calls of one job used, also those that failed. */
export interface ModelCount {
  calls: number;
  tokens: number;
}

export interface ClaudeModelOptions {
  executable: string;
  /** An alias such as `sonnet`, or a full model name. */
  model: string;
  /** Limit of one call. */
  timeoutSec: number;
  /** Only `LANG` is taken from it. */
  env: Env;
  redact: (text: string) => string;
  /** Receives every start of `claude` and the tokens that it reports. */
  count?: ModelCount;
}

/** Never has the text of the answer: it can quote the code or the secrets of the audited repository. */
export class ClaudeError extends Error {
  override readonly name = "ClaudeError";
  /** The plan or its rate limit refused, so a later try can work. */
  readonly isBusy: boolean;

  constructor(message: string, isBusy = false) {
    super(message);
    this.isBusy = isBusy;
  }
}

interface ClaudeOutput {
  exitCode: number;
  stderr: string;
  /** Undefined when standard output was not one JSON object. */
  reply: JsonRecord | undefined;
}

function textOf({ content }: Message): string {
  if (typeof content === "string") return content;
  return content.map((part) => asText(asRecord(part)["text"])).join("\n");
}

function buildArgs(model: string, { messages, responseFormat }: ModelRequest): string[] {
  const system = messages.filter(({ role }) => role === "system").map(textOf).join("\n\n");
  const args = [
    "-p",
    "--output-format", "json",
    "--model", model,
    "--tools", "",
    "--strict-mcp-config",
    "--setting-sources", "",
    "--disable-slash-commands",
    "--no-session-persistence",
    "--permission-prompts", "none",
    "--effort", "low",
    "--system-prompt", system,
  ];
  if (responseFormat !== undefined) args.push("--json-schema", JSON.stringify(responseFormat.schema));
  return args;
}

function buildInput(messages: readonly Message[]): string {
  return messages
    .filter(({ role }) => role !== "system")
    .map((message) => `${JSON.stringify({ role: message.role, content: textOf(message) })}\n`)
    .join("");
}

function parseReply(stdout: string): JsonRecord | undefined {
  try {
    const reply = asRecord(JSON.parse(stdout));
    return Object.keys(reply).length === 0 ? undefined : reply;
  } catch {
    return undefined;
  }
}

/** Runs `claude` once, as a command-line subagent of Omega, in an empty directory. */
async function callClaude(options: ClaudeModelOptions, request: ModelRequest): Promise<ClaudeOutput> {
  const { executable, model, timeoutSec, env } = options;
  const lang = env["LANG"];
  const run = await withTempDir((dir) =>
    new CommandSubagentRunner().run({
      task: "Headless Claude call",
      stdin: buildInput(request.messages),
      ...(request.signal && { signal: request.signal }),
      profile: createShellSubagentProfile({
        id: "claude",
        name: "Claude (headless)",
        command: executable,
        args: buildArgs(model, request),
        // Omega adds PATH, HOME and the temp directory. With an API key, claude would bill it instead of the plan.
        env: lang === undefined ? {} : { LANG: lang },
        timeoutMs: timeoutSec * 1000,
      }),
      sandbox: new LocalSandbox({ mode: "local", root: dir, inheritEnv: false }),
    }),
  );
  if (run.status === "timed_out") throw new ClaudeError(`claude did not answer within ${String(timeoutSec)} s`);
  if (run.status === "cancelled") throw new ClaudeError("claude was stopped");
  return { exitCode: run.exitCode, stderr: run.stderr, reply: parseReply(run.stdout) };
}

function describeProblem({ exitCode, reply }: ClaudeOutput, needsStructure: boolean): string | undefined {
  if (exitCode !== 0) return `claude ended with exit code ${String(exitCode)}`;
  if (reply === undefined) return "claude did not write a JSON object";
  if (reply["is_error"] === true || reply["subtype"] !== "success") return "claude reported an error";
  if (needsStructure && reply["structured_output"] === undefined) return "claude gave no structured output";
  if (!needsStructure && typeof reply["result"] !== "string") return "claude gave no result";
  return undefined;
}

function toError(problem: string, { stderr, reply = {} }: ClaudeOutput, redact: (text: string) => string): ClaudeError {
  const status = reply["api_error_status"];
  // Redacted before it is cut, so that no half of a secret is left.
  const detail = redact(stderr.trim()).slice(0, MAX_STDERR_LENGTH);
  const parts = [
    typeof reply["subtype"] === "string" ? `subtype ${reply["subtype"]}` : "",
    typeof status === "number" || typeof status === "string" ? `API status ${String(status)}` : "",
    detail,
  ].filter((part) => part !== "");
  const message = [problem, ...parts].join("; ");
  // Only a reported error is about claude itself. In any other answer, the words can come from the model.
  const reported = reply["is_error"] === true ? asText(reply["result"]) : "";
  return new ClaudeError(message, REFUSAL.test(`${message}\n${reported}`));
}

function readUsage(reply: JsonRecord | undefined): ModelUsage & { totalTokens: number } {
  const usage = asRecord(reply?.["usage"]);
  const read = (name: string): number => (typeof usage[name] === "number" ? usage[name] : 0);
  const cacheWriteInputTokens = read("cache_creation_input_tokens");
  const cacheReadInputTokens = read("cache_read_input_tokens");
  const inputTokens = read("input_tokens") + cacheWriteInputTokens + cacheReadInputTokens;
  const outputTokens = read("output_tokens");
  return { inputTokens, outputTokens, totalTokens: inputTokens + outputTokens, cacheReadInputTokens, cacheWriteInputTokens };
}

/** A model on a Claude plan, asked through the `claude` command. It has no tools and sees no files. */
export function claudeModel(options: ClaudeModelOptions): ModelProvider {
  const { count = { calls: 0, tokens: 0 }, redact } = options;
  return {
    id: CLAUDE_PLAN,
    supports: ["text"],
    requestModel: options.model,
    generate: async (request): Promise<ModelResponse> => {
      if (request.tools.length > 0) throw new ClaudeError("the Claude plan model cannot call tools yet");
      count.calls += 1;
      const output = await callClaude(options, request);
      const usage = readUsage(output.reply);
      count.tokens += usage.totalTokens;
      const needsStructure = request.responseFormat !== undefined;
      const problem = describeProblem(output, needsStructure);
      if (problem !== undefined) throw toError(problem, output, redact);
      const content = needsStructure ? JSON.stringify(output.reply?.["structured_output"]) : asText(output.reply?.["result"]);
      return { content, usage };
    },
  };
}
