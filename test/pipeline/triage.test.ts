import type { JsonValue } from "@future-agi/omega-core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { AgentAnswer, AgentJob, AgentRunner, AgentUse } from "../../src/agents/run-agent.ts";
import type { AnalystResult, FixerResult, MutatorResult } from "../../src/pipeline/types.ts";
import { killMutantsPrompt } from "../../src/tirion/prompts.ts";
import { TempFork } from "../replay/fork.ts";
import { CONFIG, FakeAdapter, SOURCE_FILE, World } from "./world.ts";

const USE: AgentUse = { name: "triage", source: "model", calls: 1, tokens: 3 };

/** Answers the triage with `answer`, or fails with it. The Analyst gets no brief. */
class FakeAgents implements AgentRunner {
  answer: JsonValue | Error = { mutants: [] };
  readonly jobs: string[] = [];

  ask<T>(job: AgentJob<T>): Promise<AgentAnswer<T>> {
    this.jobs.push(job.name);
    const failure = job.name === "triage" ? this.answer : new Error("not this one");
    if (failure instanceof Error) {
      return Promise.resolve({ source: "rules", use: { ...USE, name: job.name, source: "rules", reason: failure.message } });
    }
    return Promise.resolve({ source: "model", value: job.parse(failure), use: USE });
  }

  askText(): Promise<AgentAnswer<string>> {
    throw new Error("not used");
  }
}

const verdict = (id: string, importance: number, equivalent = "no", breaks: string | null = null): JsonValue => ({
  id,
  importance,
  breaks,
  equivalent,
  reason: `about ${id}`,
});

let fork: TempFork;
let world: World;
let agents: FakeAgents;
let prompts: string[];

function configure(extra = ""): void {
  fork.clone.write("nightaudit.yml", `${CONFIG}${extra}`);
  world = new World(fork.clone.dir, fork.origin);
  world.agents = agents;
  const work = world.tirion;
  world.tirion = (request, prompt, call) => {
    if (prompt.includes("kill the surviving mutants")) prompts.push(prompt);
    return work(request, prompt, call);
  };
}

beforeEach(() => {
  fork = new TempFork();
  agents = new FakeAgents();
  prompts = [];
  configure('scope:\n  mustNeverBreak: ["money math"]\n');
});
afterEach(() => {
  fork.remove();
});

/** Merges a commit whose three lines have mutants that always survive, and audits it. */
async function audit(source = "hard a\nhard b\nhard c\n"): Promise<string> {
  fork.pushToOrigin(SOURCE_FILE, source);
  const sha = fork.clone.run("rev-parse", "HEAD");
  expect(await world.run()).toEqual({ code: 0, err: [] });
  expect(world.ledger.status(`${sha}:gatekeeper`)).toMatchObject({ state: "done" });
  return sha;
}

interface Results {
  analyst: AnalystResult;
  mutator: MutatorResult;
  fixer: FixerResult;
}

function result<S extends keyof Results>(sha: string, stage: S): Results[S] {
  const status = world.ledger.status(`${sha}:${stage}`);
  if (status.state !== "done") throw new Error(`the ${stage} stage did not finish`);
  return status.result as unknown as Results[S];
}

/** The mutant lines of a prompt, in order. */
function mutantLines(prompt: string | undefined): string[] {
  return (prompt ?? "").split("\n").filter((line) => line.startsWith(`- "${SOURCE_FILE}" line`));
}

describe("the mutant triage", () => {
  it("still starts Tirion once when every mutant is likely equivalent", async () => {
    agents.answer = { mutants: [verdict("m1", 2, "likely"), verdict("m2", 2, "likely"), verdict("m3", 2, "likely")] };
    const sha = await audit();
    expect(prompts).toHaveLength(1);
    expect(mutantLines(prompts[0])).toHaveLength(3);
    const fixer = result(sha, "fixer");
    expect(fixer.agents).toEqual([USE]);
    expect(fixer.triage?.mutants.map(({ equivalent }) => equivalent)).toEqual(["likely", "likely", "likely"]);
    expect(fixer.fixes[0]).toMatchObject({ state: "none", reason: "3 mutants unkilled, skipped: tried as often as allowed" });
  });

  it("tries a likely equivalent mutant once and the others twice", async () => {
    agents.answer = { mutants: [verdict("m1", 2), verdict("m2", 2, "likely"), verdict("m3", 2)] };
    await audit();
    expect(prompts).toHaveLength(2);
    expect(mutantLines(prompts[0])).toHaveLength(3);
    expect(mutantLines(prompts[1]).map((line) => line.split(" (")[0])).toEqual([`- "${SOURCE_FILE}" line 1`, `- "${SOURCE_FILE}" line 3`]);
  });

  it("orders the prompt and names what may break, ignoring invented ids and texts", async () => {
    agents.answer = {
      mutants: [
        verdict("m3", 1, "no", "auth"),
        verdict("m7", 1, "likely", "money math"),
        verdict("m2", 3),
        verdict("m1", 3, "maybe", "money math"),
      ],
    };
    const sha = await audit();
    expect(prompts[0]).toContain("## Surviving mutants, most important first\n");
    expect(mutantLines(prompts[0])).toEqual([
      `- "${SOURCE_FILE}" line 1 (Regex): replaced with "/x/"; may break: "money math"`,
      `- "${SOURCE_FILE}" line 3 (Regex): replaced with "/x/"`,
      `- "${SOURCE_FILE}" line 2 (Regex): replaced with "/x/"`,
    ]);
    expect(result(sha, "fixer").triage?.mutants).toHaveLength(3);
  });

  it("leaves the prompt unchanged when the agent fails", async () => {
    agents.answer = new Error("plan limit");
    const sha = await audit();
    const { survivors } = result(sha, "mutator");
    const { brief } = result(sha, "analyst");
    const adapter = new FakeAdapter(fork.clone.dir);
    expect(prompts[0]).toBe(killMutantsPrompt({ mutants: survivors, adapter, mustNeverBreak: ["money math"], brief }));
    const fixer = result(sha, "fixer");
    expect(fixer.triage).toMatchObject({ use: { source: "rules", reason: "plan limit" }, mutants: [] });
    expect(fixer.agents).toEqual([fixer.triage?.use]);
    expect(world.lines.some((line) => line.includes("no triage from the model, the fixed rules decide: plan limit"))).toBe(true);
  });

  it("tries a remembered mutant again when it may break something", async () => {
    agents.answer = { mutants: [verdict("m1", 2), verdict("m2", 2), verdict("m3", 2)] };
    await audit();
    expect(prompts).toHaveLength(2);
    agents.answer = { mutants: [verdict("m1", 2), verdict("m2", 2, "no", "money math"), verdict("m3", 2)] };
    // Trailing spaces change the lines, but not what the memory knows.
    const sha = await audit("hard a \nhard b \nhard c \n");
    expect(prompts.slice(2).map(mutantLines)).toEqual([[expect.stringContaining("line 2")], [expect.stringContaining("line 2")]]);
    expect(result(sha, "fixer").remembered?.map(({ firstSeen }) => firstSeen)).toEqual(["2026-12-18T20:00:00.000Z", "2026-12-18T20:00:00.000Z"]);
    expect(result(sha, "fixer").fixes[0]).toMatchObject({
      state: "none",
      reason: "3 mutants unkilled, skipped: tried as often as allowed or on an earlier night (2)",
    });
  });

  it("is not asked for one survivor when nothing must never break", async () => {
    configure();
    const sha = await audit("hard a\n");
    expect(agents.jobs).not.toContain("triage");
    expect(result(sha, "fixer")).not.toHaveProperty("triage");
    expect(result(sha, "fixer")).not.toHaveProperty("agents");
  });
});
