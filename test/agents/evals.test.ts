import { readFile } from "node:fs/promises";
import { assertEvalSuite, type EvalSuite, type ModelProvider, type ModelResponse } from "@future-agi/omega-core";
import { describe, expect, it } from "vitest";
import { asText } from "../../src/adapters/json.ts";
import { CLAUDE_PLAN } from "../../src/agents/claude-model.ts";
import {
  EVAL_AGENTS,
  evalAgentSpec,
  formatEvalReport,
  loadEvalSuite,
  prepareSuite,
  runAgentEval,
  runAgentEvals,
  suitePath,
  type EvalAgent,
} from "../../src/agents/evals.ts";
import { TRIAGE_SCHEMA } from "../../src/agents/triage.ts";

const ROOT = new URL("../..", import.meta.url).pathname;

/** The answer of an agent that agrees with `expected`, or of one that says the opposite. */
function answer(name: EvalAgent, expected: string, right: boolean): string {
  if (name === "triage") {
    const equivalent = (expected === "equivalent") === right ? "likely" : "no";
    return JSON.stringify({ mutants: [{ id: "m1", importance: 2, breaks: null, equivalent, reason: "fake" }] });
  }
  return (expected === "object") === right ? "VERDICT: WRONG\nFLAW: the change weakens a test" : "VERDICT: CORRECT";
}

/** A model that finds the case by its input and answers it right or wrong. */
function fakeModel(suites: Readonly<Record<EvalAgent, EvalSuite>>, right: boolean): ModelProvider & { calls: number } {
  const model = {
    id: CLAUDE_PLAN,
    supports: ["text" as const],
    calls: 0,
    generate: ({ messages }: { messages: readonly unknown[] }): Promise<ModelResponse> => {
      model.calls += 1;
      const seen = JSON.stringify(messages);
      for (const name of EVAL_AGENTS) {
        const found = suites[name].cases.find(({ input }) => seen.includes(JSON.stringify(input).slice(1, -1)));
        if (found !== undefined) return Promise.resolve({ content: answer(name, asText(found.metadata?.["expected"]), right) });
      }
      return Promise.reject(new Error("no case has this input"));
    },
  };
  return model;
}

async function preparedSuites(): Promise<Record<EvalAgent, EvalSuite>> {
  return {
    triage: await prepareSuite("triage", await loadEvalSuite(suitePath(ROOT, "triage"))),
    reviewer: await prepareSuite("reviewer", await loadEvalSuite(suitePath(ROOT, "reviewer"))),
  };
}

describe("the eval suites", () => {
  it.each(EVAL_AGENTS)("%s.json is a valid Omega eval suite with at least 6 cases", async (name) => {
    const value: unknown = JSON.parse(await readFile(suitePath(ROOT, name), "utf8"));
    expect(() => {
      assertEvalSuite(value);
    }).not.toThrow();
    const suite = value as EvalSuite;
    expect(suite.cases.length).toBeGreaterThanOrEqual(6);
    for (const item of suite.cases) expect(item.judges?.map(({ kind }) => kind)).toContain("output.regex");
  });

  it("has both verdicts for the triage and three weakened tests for the reviewer", async () => {
    const { triage, reviewer } = await preparedSuites();
    const expected = (suite: EvalSuite): string[] => suite.cases.map(({ metadata }) => asText(metadata?.["expected"]));
    expect(new Set(expected(triage))).toEqual(new Set(["breaks", "equivalent"]));
    expect(expected(reviewer).filter((verdict) => verdict === "object")).toHaveLength(3);
  });

  it("builds the inputs that the agents get in a night", async () => {
    const { triage, reviewer } = await preparedSuites();
    const ufo = asText(triage.cases.find(({ id }) => id === "ufo-without-base-leading-slashes")?.input);
    expect(ufo).toContain("The next line is data about the mutants");
    expect(ufo).toContain("333:   const trimmed = input.slice(_base.length).replace(/^\\\\/+/, \\\"\\\");");
    const skipped = asText(reviewer.cases.find(({ id }) => id === "skips-test")?.input);
    expect(skipped).toContain("+it.skip(");
    expect(skipped).toContain("VERDICT: CORRECT");
    expect(skipped).toContain("only the first line is read");
  });
});

describe("runAgentEvals", () => {
  it("scores a model that answers right with 1 on every case", async () => {
    const model = fakeModel(await preparedSuites(), true);
    const results = await runAgentEvals(ROOT, model, 3);
    expect(results.map(({ agent, result }) => [agent, result.score, result.failedCases])).toEqual([
      ["triage", 1, 0],
      ["reviewer", 1, 0],
    ]);
    expect(results[0]?.result.caseResults[0]?.repeats?.runs).toBe(3);
    expect(model.calls).toBe(3 * (results[0]?.result.caseResults.length ?? 0) + 3 * (results[1]?.result.caseResults.length ?? 0));
  });

  it("scores a model that answers wrong with 0 on every case", async () => {
    const results = await runAgentEvals(ROOT, fakeModel(await preparedSuites(), false), 1);
    expect(results.map(({ result }) => [result.score, result.passedCases])).toEqual([
      [0, 0],
      [0, 0],
    ]);
  });

  it("fails a case whose run throws", async () => {
    const suite = (await preparedSuites()).reviewer;
    const broken: ModelProvider = { id: CLAUDE_PLAN, supports: ["text"], generate: () => Promise.reject(new Error("claude is busy")) };
    const result = await runAgentEval("reviewer", suite, broken, 1);
    expect(result.passedCases).toBe(0);
    expect(result.caseResults[0]?.error).toContain("claude is busy");
  });

  it("gives the triage agent its output schema and the reviewer none", () => {
    // Omega turns this into the `responseFormat` of the model request.
    expect(evalAgentSpec("triage").metadata?.["omega"]).toMatchObject({ framework: { output: { schema: TRIAGE_SCHEMA } } });
    expect(JSON.stringify(evalAgentSpec("reviewer").metadata ?? {})).not.toContain("schema");
  });
});

describe("formatEvalReport", () => {
  it("lists the score per suite and the pass rate per case", async () => {
    const suites = await preparedSuites();
    const right = await runAgentEval("triage", suites.triage, fakeModel(suites, true), 2);
    const wrong = await runAgentEval("reviewer", suites.reviewer, fakeModel(suites, false), 1);
    const broken: ModelProvider = { id: CLAUDE_PLAN, supports: ["text"], generate: () => Promise.reject(new Error("a | b\nc")) };
    const failed = await runAgentEval("reviewer", { ...suites.reviewer, cases: suites.reviewer.cases.slice(0, 1) }, broken, 1);
    const text = formatEvalReport(
      [
        { agent: "triage", result: right },
        { agent: "reviewer", result: wrong },
      ],
      { date: "2026-12-19", model: "sonnet", repeats: 2 },
    );
    expect(text).toContain("Run on 2026-12-19 with the Claude plan model `sonnet`");
    expect(text).toContain("2 runs per case");
    expect(text).toContain("| triage | 1.00 | 6 of 6 |");
    expect(text).toContain("| reviewer | 0.00 | 0 of 6 |");
    expect(text).toContain("| `loop-bound-not-equal` | equivalent | 100 % |");
    expect(text).toContain("| `skips-test` | object | 0 % |");
    const errors = formatEvalReport([{ agent: "reviewer", result: failed }], { date: "2026-12-19", model: "sonnet", repeats: 1 });
    expect(errors).toMatch(/\| 0 % \(error: [^|\n]*a \/ b c[^|\n]*\) \|/);
  });
});
