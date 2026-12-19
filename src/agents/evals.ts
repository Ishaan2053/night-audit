import { readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  agent,
  EvalRunner,
  InMemoryTraceSink,
  OmegaRuntime,
  parseEvalSuite,
  ProviderRegistry,
  type AgentSpec,
  type EvalCase,
  type EvalCaseResult,
  type EvalSuite,
  type EvalSuiteResult,
  type JsonObject,
  type ModelProvider,
} from "@future-agi/omega-core";
import { asArray, asRecord, asText } from "../adapters/json.ts";
import type { Mutant, MutantStatus } from "../adapters/types.ts";
import { refuseApproval } from "../pipeline/workflow.ts";
import { reviewPrompt } from "../review/reviewer.ts";
import { CLAUDE_PLAN } from "./claude-model.ts";
import { buildTriageInput, TRIAGE_INSTRUCTIONS, TRIAGE_SCHEMA } from "./triage.ts";

/** The agents that have an eval suite. */
export const EVAL_AGENTS = ["triage", "reviewer"] as const;
export type EvalAgent = (typeof EVAL_AGENTS)[number];

export const EVALS_DIR = "evals";
export const EVALS_REPORT = "docs/EVALS.md";
export const DEFAULT_REPEATS = 3;

/** One suite's result, for the report. */
export interface AgentEvalResult {
  agent: EvalAgent;
  result: EvalSuiteResult;
}

export function suitePath(root: string, name: EvalAgent): string {
  return join(root, EVALS_DIR, `${name}.json`);
}

/** Reads a suite and checks it with Omega's `parseEvalSuite`. */
export async function loadEvalSuite(path: string): Promise<EvalSuite> {
  return parseEvalSuite(JSON.parse(await readFile(path, "utf8")) as unknown);
}

function lines(value: unknown): string {
  return asArray(value).map(asText).join("\n");
}

function numberOf(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isInteger(value) && value > 0 ? value : fallback;
}

/** The triage input for one mutant, built as `triageMutants` builds it. */
async function triageInput(metadata: JsonObject): Promise<string> {
  const record = asRecord(metadata["mutant"]);
  const mutant: Mutant = {
    file: asText(record["file"]),
    line: numberOf(record["line"], 1),
    mutator: asText(record["mutator"]),
    replacement: asText(record["replacement"]),
    status: asText(record["status"]) as MutantStatus,
    killedBy: [],
  };
  // The excerpt starts at `firstLine`, so the line numbers are those of the real file.
  const text = "\n".repeat(numberOf(metadata["firstLine"], 1) - 1) + lines(metadata["source"]);
  const mustNeverBreak = asArray(metadata["mustNeverBreak"]).map(asText);
  return buildTriageInput([{ id: "m1", mutant }], { mustNeverBreak, readSource: () => Promise.resolve(text) });
}

/** The reviewer prompt for one change, built as the reviewer builds it. */
function reviewerInput(metadata: JsonObject): string {
  const change = asRecord(metadata["change"]);
  return reviewPrompt({
    task: asText(change["task"]),
    claim: asText(change["claim"]),
    diff: lines(change["diff"]),
    evidence: asText(change["evidence"]),
  });
}

/**
 * The suite as the agent sees it: each case's `input` is replaced by the real input of the agent, built
 * from the case's metadata (`mutant` and `source` for the triage, `change` for the reviewer).
 */
export async function prepareSuite(name: EvalAgent, suite: EvalSuite): Promise<EvalSuite> {
  const cases = await Promise.all(
    suite.cases.map(async ({ id, metadata = {}, judges = [], tags = [] }): Promise<EvalCase> => {
      const input = name === "triage" ? await triageInput(metadata) : reviewerInput(metadata);
      return { id, input, metadata, judges, tags };
    }),
  );
  return { ...suite, cases };
}

/** The agent under test, with the instructions and output schema it has in a night. */
export function evalAgentSpec(name: EvalAgent): AgentSpec {
  if (name === "triage") {
    return agent({ name, model: CLAUDE_PLAN, instructions: TRIAGE_INSTRUCTIONS, tools: [], output: { schema: TRIAGE_SCHEMA } }).spec;
  }
  return agent({ name, model: CLAUDE_PLAN, instructions: "Answer with plain text.", tools: [] }).spec;
}

/** Runs one prepared suite against the given model, `repeats` times per case. */
export function runAgentEval(name: EvalAgent, suite: EvalSuite, provider: ModelProvider, repeats = DEFAULT_REPEATS): Promise<EvalSuiteResult> {
  const runtime = new OmegaRuntime({
    providers: new ProviderRegistry().register(provider),
    trace: new InMemoryTraceSink({ maxEvents: 10_000 }),
    autoTracing: false,
    approveTool: refuseApproval,
    modelRetry: false,
  });
  return new EvalRunner({ runtime, agent: evalAgentSpec(name) }).runSuite(suite, { repeats });
}

/** Loads, prepares and runs every suite under `root`. */
export async function runAgentEvals(root: string, provider: ModelProvider, repeats = DEFAULT_REPEATS): Promise<AgentEvalResult[]> {
  const results: AgentEvalResult[] = [];
  for (const name of EVAL_AGENTS) {
    const suite = await prepareSuite(name, await loadEvalSuite(suitePath(root, name)));
    results.push({ agent: name, result: await runAgentEval(name, suite, provider, repeats) });
  }
  return results;
}

function percent(value: number): string {
  return `${String(Math.round(value * 100))} %`;
}

function passRate(item: EvalCaseResult): number {
  return item.repeats?.passRate ?? (item.passed ? 1 : 0);
}

function caseRows({ result }: AgentEvalResult): string[] {
  return result.caseResults.map((item) => {
    const expected = asText(item.metadata?.["expected"]);
    const error = item.error === undefined ? "" : ` (error: ${item.error.replaceAll("|", "/").replaceAll("\n", " ").slice(0, 120)})`;
    return `| \`${item.id}\` | ${expected} | ${percent(passRate(item))}${error} |`;
  });
}

export interface EvalReportInfo {
  /** The day of the run, `YYYY-MM-DD`. */
  date: string;
  /** The Claude model, such as `sonnet`. */
  model: string;
  repeats: number;
}

/** The text of docs/EVALS.md. */
export function formatEvalReport(results: readonly AgentEvalResult[], { date, model, repeats }: EvalReportInfo): string {
  const out = [
    "# Agent evals",
    "",
    `Run on ${date} with the Claude plan model \`${model}\` (provider \`${CLAUDE_PLAN}\`), ${String(repeats)} runs per case.`,
    "The suites are in `evals/`; run them again with `NIGHTAUDIT_LIVE=1 pnpm eval:agents`.",
    "A case passes a run when its judges pass; its pass rate is over all its runs.",
    "",
    "| Suite | Score | Cases that passed every run |",
    "|---|---|---|",
    ...results.map(({ agent: name, result }) => `| ${name} | ${result.score.toFixed(2)} | ${String(result.passedCases)} of ${String(result.caseResults.length)} |`),
  ];
  for (const result of results) {
    out.push("", `## ${result.agent}`, "", "| Case | Expected | Pass rate |", "|---|---|---|", ...caseRows(result));
  }
  return `${out.join("\n")}\n`;
}
