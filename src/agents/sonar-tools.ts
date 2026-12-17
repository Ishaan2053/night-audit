import { tool, type JsonObject, type ToolDefinition } from "@future-agi/omega-core";
import { asArray, asRecord, asText } from "../adapters/json.ts";
import type { FileRanges } from "../adapters/types.ts";
import type { SonarIssue } from "../sonar/issues.ts";
import type { SonarMcp } from "../sonar/mcp.ts";

const MAX_RESULT_BYTES = 8 * 1024;

/** The tools whose results can support a test gap and a duplication. */
export const COVERAGE_TOOL = "sonar_coverage";
export const DUPLICATION_TOOL = "sonar_duplication";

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
  return cut(text === "" ? JSON.stringify(result.structuredContent ?? result) : text);
}

/** From the first to the last changed line. Empty when the commit only removed lines. */
function changedSpan({ ranges }: FileRanges): JsonObject {
  if (ranges.length === 0) return {};
  return { from: Math.min(...ranges.map(({ start }) => start)), to: Math.max(...ranges.map(({ end }) => end)) };
}

function knownTools({ projectKey, branch, issues, files }: SonarToolsOptions): SonarTool[] {
  const findFile = ({ path }: JsonObject): FileRanges => {
    const file = files.find((candidate) => candidate.path === path);
    if (file === undefined) throw new Error("this path is not one of the changed files");
    return file;
  };
  return [
    {
      name: "sonar_rule",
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
      request: (input) => {
        const file = findFile(input);
        return { key: `${projectKey}:${file.path}`, branch, ...changedSpan(file) };
      },
    },
    {
      name: DUPLICATION_TOOL,
      remote: "get_duplications",
      description: "Shows which code of one of the given files is also elsewhere.",
      inputSchema: { path: "string" },
      request: (input) => ({ key: `${projectKey}:${findFile(input).path}`, branch }),
    },
    {
      name: "sonar_security",
      remote: "search_sonar_issues_in_projects",
      description: "Lists up to 20 security issues of the whole project.",
      inputSchema: {},
      request: () => ({ projectKeys: [projectKey], branch, impactSoftwareQualities: ["SECURITY"], pageSize: 20 }),
    },
  ];
}

function wrap(mcp: SonarToolsOptions["mcp"], { name, remote, description, inputSchema, request }: SonarTool): ToolDefinition {
  return tool({
    name,
    description,
    inputSchema,
    annotations: { readOnly: true, approval: { mode: "never" } },
    execute: async (input: JsonObject, { signal }) => {
      const result = await mcp.callTool(remote, request(input), signal && { signal });
      const text = resultText(result);
      if (result.isError === true) throw new Error(text);
      return text;
    },
  });
}

/** The read-only tools that the server has. Code fills in the project and the branch, not the agent. */
export async function sonarTools(options: SonarToolsOptions): Promise<ToolDefinition[]> {
  const offered = new Set((await options.mcp.listTools()).map(({ name }) => name));
  return knownTools(options)
    .filter(({ remote }) => offered.has(remote))
    .map((known) => wrap(options.mcp, known));
}
