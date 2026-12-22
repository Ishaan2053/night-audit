// Without an import of Omega: the report reads these too, and every command loads the report.

/** The tools whose results can support a test gap and a duplication. */
export const COVERAGE_TOOL = "sonar_coverage";
export const DUPLICATION_TOOL = "sonar_duplication";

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

/** Whether a call of `tool` about `path` was answered. */
export function wasAnswered(calls: readonly SonarToolCall[], tool: string, path: string): boolean {
  return calls.some((call) => call.tool === tool && call.path === path && call.answered);
}
