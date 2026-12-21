import { performance } from "node:perf_hooks";
import { tool, withCustomSpan, type JsonObject, type ToolDefinition } from "@future-agi/omega-core";
import { asArray, asRecord, asText } from "../adapters/json.ts";
import type { FileRanges } from "../adapters/types.ts";
import type { SonarIssue } from "../sonar/issues.ts";
import type { SonarMcp } from "../sonar/mcp.ts";
import { coverageOfChange } from "./coverage-answer.ts";

const MAX_RESULT_BYTES = 8 * 1024;

/** The tools whose results can support a test gap and a duplication. */
export const COVERAGE_TOOL = "sonar_coverage";
export const DUPLICATION_TOOL = "sonar_duplication";
export const RULE_TOOL = "sonar_rule";
export const SECURITY_TOOL = "sonar_security";

/** One call of a tool by the agent. A type alias, so that it fits into the ledger. */
export type SonarToolCall = {
  /** The name of the tool for the agent. */
  tool: string;
  /** The name of the tool of the MCP server. */
  remote: string;
  /** The changed file that the call was about, when it named one. */
  path?: string;
  /** False when the call threw: the agent asked for something it may not, or the server failed. */
  answered: boolean;
  durationMs: number;
};

/** The tools for the agent, and what it called. */
export interface SonarToolSet {
  tools: ToolDefinition[];
  /** Every call so far, in their order. */
  calls: () => SonarToolCall[];
  /**
   * Runs one offered tool from code, by its name for the agent, as the agent would: the call is recorded
   * in `calls`. Rejects when the server does not offer it, or when the call fails.
   */
  run: (name: string, input: JsonObject) => Promise<string>;
}

export interface SonarToolsOptions {
  mcp: Pick<SonarMcp, "listTools" | "callTool">;
  projectKey: string;
  branch: string;
  /** Only their rules can be looked up. */
  issues: readonly Pick<SonarIssue, "rule">[];
  /** Only these can be looked up. */
  files: readonly FileRanges[];
}

/** A tool for the agent, and the tool of the server behind it. */
interface SonarTool {
  name: string;
  remote: string;
  description: string;
  inputSchema: Record<string, "string">;
  /** Builds the arguments of the server's tool. Throws when the agent may not ask for this. */
  request: (input: JsonObject) => JsonObject;
  /** Turns the full text of an answer into the text for the agent. Without it, the text is cut. */
  answer?: (input: JsonObject, text: string) => string;
}

function cut(text: string): string {
  const bytes = new TextEncoder().encode(text).subarray(0, MAX_RESULT_BYTES);
  // As a stream, so that a character that was cut in half is left out.
  return new TextDecoder().decode(bytes, { stream: true });
}

/** The shape of the results is not confirmed, so anything without text is passed on as JSON. */
function resultText(result: Awaited<ReturnType<SonarMcp["callTool"]>>): string {
  const text = asArray(result.content)
    .map((part) => asText(asRecord(part)["text"]))
    .filter((part) => part !== "")
    .join("\n");
  return text === "" ? JSON.stringify(result.structuredContent ?? result) : text;
}

function knownTools({ projectKey, branch, issues, files }: SonarToolsOptions): SonarTool[] {
  const findFile = ({ path }: JsonObject): FileRanges => {
    const file = files.find((candidate) => candidate.path === path);
    if (file === undefined) throw new Error("this path is not one of the changed files");
    return file;
  };
  return [
    {
      name: RULE_TOOL,
      remote: "show_rule",
      description: "Explains the SonarQube rule of one of the given issues.",
      inputSchema: { rule: "string" },
      request: ({ rule }) => {
        const known = issues.find((issue) => issue.rule === rule);
        if (known === undefined) throw new Error("this rule is not the rule of a given issue");
        return { key: known.rule };
      },
    },
    {
      name: COVERAGE_TOOL,
      remote: "get_file_coverage_details",
      description: "Shows which lines of one of the given files the tests do not cover.",
      inputSchema: { path: "string" },
      // The server takes only `key`, `branch` and `pullRequest`; the changed lines are picked out here.
      request: (input) => ({ key: `${projectKey}:${findFile(input).path}`, branch }),
      answer: (input, text) => cut(coverageOfChange(findFile(input), text) ?? text),
    },
    {
      name: DUPLICATION_TOOL,
      remote: "get_duplications",
      description: "Shows which code of one of the given files is also elsewhere.",
      inputSchema: { path: "string" },
      request: (input) => ({ key: `${projectKey}:${findFile(input).path}`, branch }),
    },
    {
      name: SECURITY_TOOL,
      remote: "search_sonar_issues_in_projects",
      description: "Lists up to 20 security issues of the whole project.",
      inputSchema: {},
      request: () => ({ projectKeys: [projectKey], branch, impactSoftwareQualities: ["SECURITY"], pageSize: 20 }),
    },
  ];
}

/** The path that a call names, only when it is one of the changed files. */
function pathOf({ path }: JsonObject, files: readonly FileRanges[]): string | undefined {
  return files.find((file) => file.path === path)?.path;
}

async function callRemote(mcp: SonarToolsOptions["mcp"], known: SonarTool, input: JsonObject, signal: AbortSignal | undefined): Promise<string> {
  const result = await mcp.callTool(known.remote, known.request(input), signal && { signal });
  const text = resultText(result);
  if (result.isError === true) throw new Error(cut(text));
  return known.answer === undefined ? cut(text) : known.answer(input, text);
}

/** Calls the server's tool behind `known` and records the call. */
async function runRecorded(
  { mcp, files }: SonarToolsOptions,
  known: SonarTool,
  calls: SonarToolCall[],
  input: JsonObject,
  signal: AbortSignal | undefined,
): Promise<string> {
  const { name, remote } = known;
  const path = pathOf(input, files);
  const started = performance.now();
  let answered = false;
  try {
    // A span of the agent's run, through its trace sink. Outside a run, nothing is recorded.
    const text = await withCustomSpan("sonarqube.mcp", { tool: name, remote }, () => callRemote(mcp, known, input, signal));
    answered = true;
    return text;
  } finally {
    const durationMs = Math.round(performance.now() - started);
    calls.push({ tool: name, remote, ...(path !== undefined && { path }), answered, durationMs });
  }
}

function wrap(options: SonarToolsOptions, known: SonarTool, calls: SonarToolCall[]): ToolDefinition {
  const { name, description, inputSchema } = known;
  return tool({
    name,
    description,
    inputSchema,
    annotations: { readOnly: true, approval: { mode: "never" } },
    execute: (input: JsonObject, { signal }) => runRecorded(options, known, calls, input, signal),
  });
}

/**
 * The read-only tools that the server has, and the calls of them. Code fills in the project and the
 * branch, not the agent.
 */
export async function sonarTools(options: SonarToolsOptions): Promise<SonarToolSet> {
  const offered = new Set((await options.mcp.listTools()).map(({ name }) => name));
  const calls: SonarToolCall[] = [];
  const available = knownTools(options).filter(({ remote }) => offered.has(remote));
  const run = (name: string, input: JsonObject): Promise<string> => {
    const known = available.find((candidate) => candidate.name === name);
    if (known === undefined) return Promise.reject(new Error(`the SonarQube MCP server does not offer ${name}`));
    // The client's request timeout bounds the call, as for the agent.
    return runRecorded(options, known, calls, input, undefined);
  };
  const tools = available.map((known) => wrap(options, known, calls));
  return { tools, calls: () => calls.map((call) => ({ ...call })), run };
}

/** Whether a call of `tool` about `path` was answered. */
export function wasAnswered(calls: readonly SonarToolCall[], tool: string, path: string): boolean {
  return calls.some((call) => call.tool === tool && call.path === path && call.answered);
}

/** `The analyst read SonarQube: show_rule (2), get_file_coverage_details (1).` Counts every call, in the order of the first. */
export function describeSonarCalls(calls: readonly SonarToolCall[], who = "The analyst"): string {
  if (calls.length === 0) return `${who} did not read SonarQube.`;
  const counts = new Map<string, number>();
  for (const { remote } of calls) counts.set(remote, (counts.get(remote) ?? 0) + 1);
  const named = [...counts].map(([remote, count]) => `${remote} (${String(count)})`);
  return `${who} read SonarQube: ${named.join(", ")}.`;
}
