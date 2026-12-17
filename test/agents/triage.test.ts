import type { JsonValue } from "@future-agi/omega-core";
import { describe, expect, it } from "vitest";
import type { Mutant } from "../../src/adapters/types.ts";
import type { AgentAnswer, AgentJob, AgentRunner } from "../../src/agents/run-agent.ts";
import { checkTriage, rankMutants, triageMutants, type Triage, type TriageRequest } from "../../src/agents/triage.ts";
import { mutantKey } from "../../src/pipeline/guardrails.ts";

function mutant(line: number, overrides: Partial<Mutant> = {}): Mutant {
  return { file: "src/a.ts", line, mutator: "Regex", status: "survived", replacement: "/x/", killedBy: [], ...overrides };
}

const MUTANTS = [mutant(3), mutant(12, { status: "no-coverage" })];
const USE = { name: "triage", source: "model", calls: 1, tokens: 5 } as const;
const SOURCE = Array.from({ length: 30 }, (_, index) => `line ${String(index + 1)}`).join("\n");

/** Gives a prepared answer, fails with an error, or throws. */
class FakeAgents implements AgentRunner {
  answer: JsonValue | Error = { mutants: [] };
  throws = false;
  readonly jobs: AgentJob<unknown>[] = [];

  ask<T>(job: AgentJob<T>): Promise<AgentAnswer<T>> {
    this.jobs.push(job);
    if (this.throws) return Promise.reject(new Error("the runner broke"));
    if (this.answer instanceof Error) {
      return Promise.resolve({ source: "rules", use: { ...USE, source: "rules", reason: this.answer.message } });
    }
    return Promise.resolve({ source: "model", value: job.parse(this.answer), use: USE });
  }

  askText(): Promise<AgentAnswer<string>> {
    throw new Error("not used");
  }
}

function request(agents: AgentRunner | undefined, overrides: Partial<TriageRequest> = {}): TriageRequest {
  return {
    agents,
    commit: "abcdef1234",
    mutants: MUTANTS,
    mustNeverBreak: ["money math"],
    readSource: () => Promise.resolve(SOURCE),
    timeoutMs: 1000,
    ...overrides,
  };
}

describe("triageMutants", () => {
  it("asks once, without tools, with the mutants and their source as data", async () => {
    const agents = new FakeAgents();
    await triageMutants(request(agents));
    expect(agents.jobs).toHaveLength(1);
    const [job] = agents.jobs;
    expect(job).toMatchObject({ name: "triage", tools: [], maxTurns: 1, timeoutMs: 1000 });
    const [note, line] = (job?.input ?? "").split("\n");
    expect(note).toContain("data");
    const data = JSON.parse(line ?? "") as { mutants: { id: string; source: string[] }[]; mustNeverBreak: string[] };
    expect(data.mustNeverBreak).toEqual(["money math"]);
    expect(data.mutants.map(({ id }) => id)).toEqual(["m1", "m2"]);
    expect(data.mutants[0]).toMatchObject({ file: "src/a.ts", line: 3, mutator: "Regex", replacement: "/x/", status: "survived" });
    expect(data.mutants[0]?.source).toEqual(Array.from({ length: 13 }, (_, index) => `${String(index + 1)}: line ${String(index + 1)}`));
    expect(data.mutants[1]?.source).toHaveLength(21);
    expect(data.mutants[1]?.source[0]).toBe("2: line 2");
  });

  it("sends the first 40 mutants, and reads each file once", async () => {
    const agents = new FakeAgents();
    const reads: string[] = [];
    const mutants = Array.from({ length: 45 }, (_, index) => mutant(index + 1));
    const triage = await triageMutants(request(agents, { mutants, readSource: (file) => (reads.push(file), Promise.resolve(SOURCE)) }));
    const data = JSON.parse(agents.jobs[0]?.input.split("\n")[1] ?? "") as { mutants: unknown[] };
    expect(data.mutants).toHaveLength(40);
    expect(reads).toEqual(["src/a.ts"]);
    expect(triage.mutants).toHaveLength(45);
  });

  it("sends a mutant without source when its file cannot be read", async () => {
    const agents = new FakeAgents();
    await triageMutants(request(agents, { readSource: () => Promise.reject(new Error("gone")) }));
    const data = JSON.parse(agents.jobs[0]?.input.split("\n")[1] ?? "") as { mutants: { source: string[] }[] };
    expect(data.mutants[0]?.source).toEqual([]);
  });

  it("leaves the order to the fixed rules without agents, when the agent fails and when it throws", async () => {
    expect(await triageMutants(request(undefined))).toEqual({
      use: { name: "triage", source: "rules", calls: 0, tokens: 0, reason: "agents.model is none" },
      mutants: [],
    });
    const agents = new FakeAgents();
    agents.answer = new Error("plan limit");
    expect(await triageMutants(request(agents))).toMatchObject({ use: { source: "rules", reason: "plan limit" }, mutants: [] });
    agents.throws = true;
    expect(await triageMutants(request(agents))).toMatchObject({ use: { source: "rules", reason: "the runner broke" }, mutants: [] });
  });
});

describe("checkTriage", () => {
  it("drops invented and repeated ids, invented texts, and defaults what is left out", () => {
    const answer = {
      mutants: [
        { id: "m2", importance: 1, breaks: "money math", equivalent: "likely", reason: "x".repeat(300) },
        { id: "m2", importance: 3, breaks: null, equivalent: "no", reason: "again" },
        { id: "m9", importance: 1, breaks: null, equivalent: "no", reason: "invented" },
        { id: "m1", importance: 7, breaks: "auth", equivalent: "surely", reason: 5 },
      ],
    };
    const [first, second, ...rest] = checkTriage(answer, MUTANTS, ["money math"]);
    expect(first).toEqual({ key: mutantKey(mutant(12, { status: "no-coverage" })), importance: 1, breaks: "money math", equivalent: "likely", reason: "x".repeat(200) });
    expect(second).toEqual({ key: mutantKey(mutant(3)), importance: 2, breaks: null, equivalent: "no", reason: "" });
    expect(rest).toEqual([]);
  });

  it("gives a missing mutant importance 2 and `no`", () => {
    expect(checkTriage({ mutants: [] }, [mutant(3)], [])).toEqual([
      { key: mutantKey(mutant(3)), importance: 2, breaks: null, equivalent: "no", reason: "" },
    ]);
    expect(checkTriage("nonsense", [mutant(3), mutant(3)], [])).toHaveLength(1);
  });
});

describe("rankMutants", () => {
  const triage = (mutants: Triage["mutants"], source: "model" | "rules" = "model"): Triage => ({ use: { ...USE, source }, mutants });
  const a = mutant(5);
  const b = mutant(2, { file: "src/b.ts" });
  const c = mutant(9, { status: "no-coverage" });
  const d = mutant(1);
  const entry = (m: Mutant, importance: 1 | 2 | 3, breaks: string | null = null): Triage["mutants"][number] => ({
    key: mutantKey(m),
    importance,
    breaks,
    equivalent: "no",
    reason: "",
  });

  it("sorts by breaks, importance, coverage, file and line", () => {
    const ranked = rankMutants([a, b, c, d], triage([entry(a, 2), entry(b, 3, "auth"), entry(c, 2), entry(d, 2)]));
    expect(ranked).toEqual([b, c, d, a]);
  });

  it("keeps the order without a triage of a model", () => {
    expect(rankMutants([a, b, c], undefined)).toEqual([a, b, c]);
    expect(rankMutants([a, b, c], triage([entry(c, 1)], "rules"))).toEqual([a, b, c]);
  });
});
