import type { ToolDefinition } from "@future-agi/omega-core";
import { describeError } from "../pipeline/failure.ts";
import { createRedactor } from "../report/redact.ts";
import type { SonarMcp } from "../sonar/mcp.ts";
import type { AgentRunner, AgentUse } from "./run-agent.ts";
import { sonarTools, type SonarToolCall, type SonarToolSet, type SonarToolsOptions } from "./sonar-tools.ts";

const MAX_PROBLEM_LENGTH = 300;

/** The SonarQube tools of one agent's job, and the calls of them. */
export interface SonarConnection {
  mcp?: SonarMcp;
  tools: ToolDefinition[];
  calls: () => SonarToolCall[];
  /** Runs one of the server's tools from code, whether the agent gets it or not. Missing without a server. */
  run?: SonarToolSet["run"];
  /** Why there are no tools. */
  problem?: string;
}

export interface ConnectRequest extends Omit<SonarToolsOptions, "mcp"> {
  agents: AgentRunner | undefined;
  /** Opens the client of the SonarQube MCP server. The caller closes it with `closeQuietly`. */
  openMcp?: (() => SonarMcp) | undefined;
  /** Which of the tools the agent gets, by their names for the agent. Without it, all of them. */
  only?: readonly string[];
}

const NO_CALLS = (): SonarToolCall[] => [];

/** Opens the server and lists its tools. Never throws: without tools, `problem` says why. */
export async function connectSonar(request: ConnectRequest): Promise<SonarConnection> {
  const { agents, openMcp, only } = request;
  // Nobody would use the tools.
  if (agents === undefined) return { tools: [], calls: NO_CALLS };
  if (openMcp === undefined) return { tools: [], calls: NO_CALLS, problem: "it is not set up" };
  let mcp: SonarMcp | undefined;
  try {
    mcp = openMcp();
    const set = await sonarTools({ ...request, mcp });
    const tools = only === undefined ? set.tools : set.tools.filter(({ name }) => only.includes(name));
    return { mcp, tools, calls: set.calls, run: set.run, ...(tools.length === 0 && { problem: "it has none of the known tools" }) };
  } catch (error) {
    // Redacted before it is cut, so that no half of a secret is left.
    const problem = createRedactor()(describeError(error)).slice(0, MAX_PROBLEM_LENGTH);
    return { ...(mcp && { mcp }), tools: [], calls: NO_CALLS, problem };
  }
}

export async function closeQuietly(mcp: SonarMcp | undefined): Promise<void> {
  try {
    await mcp?.close();
  } catch {
    // The advice does not depend on it.
  }
}

/** Adds to `use` why the agent had no SonarQube tools. */
export function addProblem(use: AgentUse, problem: string | undefined): AgentUse {
  if (problem === undefined) return use;
  const note = `without the SonarQube MCP server: ${problem}`;
  return { ...use, reason: use.reason === undefined ? note : `${use.reason}; ${note}` };
}
