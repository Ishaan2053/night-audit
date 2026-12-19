import {
  agent,
  createOmega,
  OmegaGuardrailBlockedError,
  type GuardrailPolicy,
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
/** Only a warning in the trace: see `spendBudget` below. */
const MAX_RUN_TOKENS = 100_000;

/** Omega's built-in check for credentials, on the input and the answer of every agent. */
export const NO_SECRETS: GuardrailPolicy = {
  id: "no-secrets",
  description: "No credentials in input or answer",
  severity: "block",
  builtin: "secrets",
};

/** What one job used. A type alias, so that it fits into the ledger. */
export type AgentUse = {
  name: string;
  /** `rules` when the fixed rules have to decide, because there is no answer. */
  source: "model" | "rules";
  /** How often the model was started, also without success. */
  calls: number;
  tokens: number;
  reason?: string;
  /** The id of the guardrail of Omega that blocked the run. Then the source is `rules`. */
  guardrail?: string;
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

/** No more calls of `claude` for this commit. */
class CallLimitError extends Error {
  override readonly name = "CallLimitError";

  constructor(limit: number) {
    super(`the limit of ${String(limit)} model calls for this commit is reached`);
  }
}

/** Omega can wrap the error of a model. */
function findCause<E extends Error>(error: unknown, type: new (...args: never[]) => E): E | undefined {
  const seen = new Set<unknown>();
  let current = error;
  while (current instanceof Error && !seen.has(current)) {
    if (current instanceof type) return current;
    seen.add(current);
    current = current.cause;
  }
  return undefined;
}

function isBusy(error: unknown): boolean {
  return findCause(error, ClaudeError)?.isBusy ?? false;
}

class ClaudeAgents implements AgentRunner {
  readonly #options: AgentsOptions;
  readonly #clock: Clock;
  readonly #redact: (text: string) => string;
  /** Starts of `claude` by commit. Only in memory, so it starts again after a kill. */
  readonly #calls = new Map<string, number>();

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
      const run = await app.run(prompt, { signal });
      // Unlike `runJson`, `run` returns the refusal as its content.
      const blocked = run.guardrails?.find(({ action }) => action === "blocked");
      if (blocked !== undefined) throw new OmegaGuardrailBlockedError(blocked, run);
      const { content } = run;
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
      beforeStart: () => {
        this.#startCall(commit);
      },
    });
    return createOmega({
      providers: [model],
      // Always with a list of tools: without one, the agent could get others.
      agents: [
        agent({ name: `${name}-${shortSha(commit)}`, model: CLAUDE_PLAN, instructions, tools, guardrails: [NO_SECRETS], ...(output && { output }) }),
      ],
      maxTurns,
      ...(trace && { trace }),
      autoTracing: false,
      approveTool: refuseApproval,
      // Otherwise Omega repeats some failed calls by itself, up to three times and on its own clock.
      modelRetry: false,
      // `block` would refuse every call: `claude` cannot cap its output.
      spendBudget: { mode: "warn", maxRunTokens: MAX_RUN_TOKENS },
    });
  }

  #isAtLimit(commit: string): boolean {
    return (this.#calls.get(commit) ?? 0) >= this.#options.config.maxCallsPerCommit;
  }

  /** In the model provider, because one job can call the model several times. */
  #startCall(commit: string): void {
    if (this.#isAtLimit(commit)) throw new CallLimitError(this.#options.config.maxCallsPerCommit);
    this.#calls.set(commit, (this.#calls.get(commit) ?? 0) + 1);
  }

  async #answer<T>(setup: Setup<T>, run: (app: OmegaApp, signal: AbortSignal) => Promise<T>): Promise<AgentAnswer<T>> {
    const count: ModelCount = { calls: 0, tokens: 0 };
    const start = (): Promise<T> => run(this.#createApp(setup, count), AbortSignal.timeout(setup.timeoutMs ?? DEFAULT_TIMEOUT_MS));
    try {
      if (this.#isAtLimit(setup.commit)) throw new CallLimitError(this.#options.config.maxCallsPerCommit);
      const value = await this.#withSecondTry(start, setup.commit);
      return { source: "model", value, use: { name: setup.name, source: "model", ...count } };
    } catch (error) {
      const blocked = findCause(error, OmegaGuardrailBlockedError);
      if (blocked !== undefined) {
        const guardrail = blocked.outcome.guardrailId;
        const reason = `guardrail ${guardrail} blocked the ${setup.name} agent`;
        return { source: "rules", use: { name: setup.name, source: "rules", ...count, reason, guardrail } };
      }
      const reason = this.#redact(describeError(findCause(error, CallLimitError) ?? error)).slice(0, MAX_REASON_LENGTH);
      return { source: "rules", use: { name: setup.name, source: "rules", ...count, reason } };
    }
  }

  async #withSecondTry<T>(start: () => Promise<T>, commit: string): Promise<T> {
    try {
      return await start();
    } catch (error) {
      if (!isBusy(error)) throw error;
    }
    // No need to wait for a try that cannot call the model.
    if (this.#isAtLimit(commit)) throw new CallLimitError(this.#options.config.maxCallsPerCommit);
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
