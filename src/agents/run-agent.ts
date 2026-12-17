import {
  agent,
  createOmega,
  type JsonObject,
  type JsonValue,
  type OmegaApp,
  type ToolDefinition,
  type TraceSink,
} from "@future-agi/omega-core";
import { systemClock, type Clock } from "../clock.ts";
import type { Env } from "../config/load.ts";
import type { NightAuditConfig } from "../config/schema.ts";
import { findClaude } from "../git/executable.ts";
import { describeError } from "../pipeline/failure.ts";
import { shortSha } from "../pipeline/types.ts";
import { refuseApproval } from "../pipeline/workflow.ts";
import { createRedactor } from "../report/redact.ts";
import { CLAUDE_PLAN, ClaudeError, claudeModel, type ModelCount } from "./claude-model.ts";

const DEFAULT_TIMEOUT_MS = 5 * 60_000;
const BUSY_DELAY_MS = 60_000;
const MAX_REASON_LENGTH = 600;

/** What one job used. A type alias, so that it fits into the ledger. */
export type AgentUse = {
  name: string;
  /** `rules` when the fixed rules have to decide, because there is no answer. */
  source: "model" | "rules";
  /** How often the model was started, also without success. */
  calls: number;
  tokens: number;
  reason?: string;
};

export type AgentAnswer<T> = { source: "model"; value: T; use: AgentUse } | { source: "rules"; use: AgentUse };

export interface AgentJob<T> {
  name: string;
  commit: string;
  instructions: string;
  input: string;
  schema: JsonObject;
  /** Checks the answer. When it throws, there is no answer. */
  parse: (value: JsonValue) => T;
  tools?: ToolDefinition[];
  maxTurns?: number;
  /** Limit of one try with all its calls. */
  timeoutMs?: number;
}

export interface TextJob {
  name: string;
  commit: string;
  prompt: string;
  timeoutMs?: number;
}

/** Asks a model. Never throws: without an answer, the source is `rules` and `use` has the reason. */
export interface AgentRunner {
  ask<T>(job: AgentJob<T>): Promise<AgentAnswer<T>>;
  askText(job: TextJob): Promise<AgentAnswer<string>>;
}

export interface AgentsOptions {
  config: NightAuditConfig["agents"];
  /** Found when the first job needs it. */
  executable?: string;
  clock?: Clock;
  env?: Env;
  redact?: (text: string) => string;
  trace?: TraceSink | undefined;
}

/** The parts of an Omega app that differ between the jobs. */
interface Setup<T> {
  name: string;
  commit: string;
  instructions: string;
  tools: ToolDefinition[];
  output?: { schema: JsonObject; parse: (value: JsonValue) => T };
  maxTurns: number;
  timeoutMs: number | undefined;
}

/** Omega can wrap the error of a model. */
function isBusy(error: unknown): boolean {
  const seen = new Set<unknown>();
  let current = error;
  while (current instanceof Error && !seen.has(current)) {
    if (current instanceof ClaudeError) return current.isBusy;
    seen.add(current);
    current = current.cause;
  }
  return false;
}

class ClaudeAgents implements AgentRunner {
  readonly #options: AgentsOptions;
  readonly #clock: Clock;
  readonly #redact: (text: string) => string;

  constructor(options: AgentsOptions) {
    this.#options = options;
    this.#clock = options.clock ?? systemClock;
    this.#redact = options.redact ?? createRedactor();
  }

  ask<T>(job: AgentJob<T>): Promise<AgentAnswer<T>> {
    const { name, commit, instructions, input, schema, parse, tools = [], maxTurns = 1, timeoutMs } = job;
    const setup = { name, commit, instructions, tools, output: { schema, parse }, maxTurns, timeoutMs };
    return this.#answer(setup, async (app, signal) => (await app.runJson<T>(input, { maxRepairs: 1, signal })).value);
  }

  askText({ name, commit, prompt, timeoutMs }: TextJob): Promise<AgentAnswer<string>> {
    const setup = { name, commit, instructions: "Answer with plain text.", tools: [], maxTurns: 1, timeoutMs };
    return this.#answer(setup, async (app, signal) => {
      const { content } = await app.run(prompt, { signal });
      if (typeof content !== "string" || content.trim() === "") throw new Error("the model gave an empty answer");
      return content;
    });
  }

  #createApp<T>({ name, commit, instructions, tools, output, maxTurns }: Setup<T>, count: ModelCount): OmegaApp {
    const { config, env = process.env, executable = findClaude(), trace } = this.#options;
    const model = claudeModel({
      executable,
      model: config.claudeModel,
      timeoutSec: config.timeoutSec,
      env,
      redact: this.#redact,
      count,
    });
    return createOmega({
      providers: [model],
      // Always with a list of tools: without one, the agent could get others.
      agents: [agent({ name: `${name}-${shortSha(commit)}`, model: CLAUDE_PLAN, instructions, tools, ...(output && { output }) })],
      maxTurns,
      ...(trace && { trace }),
      autoTracing: false,
      approveTool: refuseApproval,
      // Otherwise Omega repeats some failed calls by itself, up to three times and on its own clock.
      modelRetry: false,
    });
  }

  async #answer<T>(setup: Setup<T>, run: (app: OmegaApp, signal: AbortSignal) => Promise<T>): Promise<AgentAnswer<T>> {
    const count: ModelCount = { calls: 0, tokens: 0 };
    const start = (): Promise<T> => run(this.#createApp(setup, count), AbortSignal.timeout(setup.timeoutMs ?? DEFAULT_TIMEOUT_MS));
    try {
      const value = await this.#withSecondTry(start);
      return { source: "model", value, use: { name: setup.name, source: "model", ...count } };
    } catch (error) {
      const reason = this.#redact(describeError(error)).slice(0, MAX_REASON_LENGTH);
      return { source: "rules", use: { name: setup.name, source: "rules", ...count, reason } };
    }
  }

  async #withSecondTry<T>(start: () => Promise<T>): Promise<T> {
    try {
      return await start();
    } catch (error) {
      if (!isBusy(error)) throw error;
    }
    await this.#clock.sleep(BUSY_DELAY_MS);
    return start();
  }
}

/** Undefined for the model `none`. Starts nothing before the first job. */
export function createAgents(options: AgentsOptions): AgentRunner | undefined {
  return options.config.model === "none" ? undefined : new ClaudeAgents(options);
}

/** Asks the agents, or says that the fixed rules decide when there are none. */
export function askAgent<T>(agents: AgentRunner | undefined, job: AgentJob<T>): Promise<AgentAnswer<T>> {
  if (agents !== undefined) return agents.ask(job);
  const use: AgentUse = { name: job.name, source: "rules", calls: 0, tokens: 0, reason: "agents.model is none" };
  return Promise.resolve({ source: "rules", use });
}
