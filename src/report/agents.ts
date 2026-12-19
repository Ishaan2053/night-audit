import type { AgentUse } from "../agents/run-agent.ts";
import type { AnalystResult, FixerResult } from "../pipeline/types.ts";

/** The agents of Omega that the table shows, in this order. */
export const AGENT_NAMES = ["analyst", "triage", "reviewer", "repair-brief"] as const;

export type AgentName = (typeof AGENT_NAMES)[number];

/** What the ledger has of one commit, for the table. Both results are missing in older ledgers. */
export interface AgentResults {
  sha: string;
  analyst?: Pick<AnalystResult, "agents"> | undefined;
  fixer?: Pick<FixerResult, "agents"> | undefined;
  /** The repair agent of each repair of the commit. Missing without a repair. */
  repairs?: readonly AgentUse[] | undefined;
}

/** One row of the table of agents. */
export interface AgentRow {
  name: AgentName;
  /** Commits for which the agent was asked. An agent that was not needed was not asked. */
  commits: number;
  /** Runs with an answer of a model. */
  model: number;
  /** Runs without an answer, in which the fixed rules decided. */
  rules: number;
  /** Runs that a guardrail of Omega blocked. They are counted in `rules` too. */
  blocked: number;
  calls: number;
  tokens: number;
  /** Why the fixed rules decided, the last time they did. Missing when they never did or gave no reason. */
  lastReason?: string;
}

function rowOf(name: AgentName, uses: readonly { sha: string; use: AgentUse }[]): AgentRow {
  const own = uses.filter(({ use }) => use.name === name);
  const lastReason = own.findLast(({ use }) => use.source === "rules" && use.reason !== undefined)?.use.reason;
  return {
    name,
    commits: new Set(own.map(({ sha }) => sha)).size,
    model: own.filter(({ use }) => use.source === "model").length,
    rules: own.filter(({ use }) => use.source === "rules").length,
    blocked: own.filter(({ use }) => use.guardrail !== undefined).length,
    calls: own.reduce((total, { use }) => total + use.calls, 0),
    tokens: own.reduce((total, { use }) => total + use.tokens, 0),
    ...(lastReason !== undefined && { lastReason }),
  };
}

/**
 * One row for each of `analyst`, `triage`, `reviewer` and `repair-brief`, counted from the `agents` of the
 * Analyst's and the Fixer's results and from the repairs, oldest commit first. Empty when no agent ran, such
 * as with `agents.model: none`.
 */
export function agentRows(results: readonly AgentResults[]): AgentRow[] {
  const uses = results.flatMap(({ sha, analyst, fixer, repairs }) =>
    [...(analyst?.agents ?? []), ...(fixer?.agents ?? []), ...(repairs ?? [])].map((use) => ({ sha, use })),
  );
  if (uses.length === 0) return [];
  return AGENT_NAMES.map((name) => rowOf(name, uses));
}
