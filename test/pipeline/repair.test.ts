import { spawn } from "node:child_process";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { AgentAnswer, AgentJob, AgentRunner } from "../../src/agents/run-agent.ts";
import { CI_TIMEOUT_MS } from "../../src/pipeline/analyst.ts";
import type { GatekeeperResult } from "../../src/pipeline/types.ts";
import { buildReport } from "../../src/report/build.ts";
import { nightOf } from "../../src/report/night.ts";
import { TempFork } from "../replay/fork.ts";
import { CONFIG, DONE, isRepairPrompt, parked, redUntilRepaired, SOURCE_FILE, TEST_FILE, World, write } from "./world.ts";

const PROGRAM = fileURLToPath(new URL("pipeline-process.ts", import.meta.url));

let fork: TempFork;
let sha: string;
beforeEach(() => {
  fork = new TempFork();
  fork.clone.write("nightaudit.yml", CONFIG);
  // Only a weak line: one fix of tests, one pull request.
  fork.pushToOrigin(SOURCE_FILE, "weak\n");
  sha = fork.clone.run("rev-parse", "HEAD");
});
afterEach(() => {
  fork.remove();
});

function newWorld(): World {
  return new World(fork.clone.dir, fork.origin);
}

function onMain(path: string): string {
  return fork.clone.run("--git-dir", fork.origin, "show", `main:${path}`);
}

function gatekeeper(world: World): GatekeeperResult {
  const status = world.ledger.status(`${sha}:gatekeeper`);
  if (status.state !== "done") throw new Error(`the gatekeeper is ${status.state}`);
  return status.result as unknown as GatekeeperResult;
}

/** The state of the push of a repaired head, which has the head in its key. */
function repairPush(world: World): string {
  const prefix = `${sha}:mutator:push-repair:`;
  const entry = world.ledger.entries().findLast((candidate) => candidate.type === "effect" && candidate.key.startsWith(prefix));
  return entry?.type === "effect" ? entry.state : "none";
}

function parkedReason(world: World): string {
  const [entry] = world.ledger.parked();
  expect(entry).toMatchObject({ stage: "gatekeeper" });
  return entry?.reason ?? "";
}

/** Changes the repair's work, and keeps the rest of `redUntilRepaired`. */
function repairWrites(world: World, path: string, text: string): void {
  const work = world.tirion;
  world.tirion = (request, prompt, call) => {
    if (!isRepairPrompt(prompt)) return work(request, prompt, call);
    write(request.cwd, path, text);
    return DONE;
  };
}

/** The repair agent answers; every other agent gives the fixed rules. */
class RepairAgents implements AgentRunner {
  readonly jobs: AgentJob<unknown>[] = [];

  ask<T>(job: AgentJob<T>): Promise<AgentAnswer<T>> {
    this.jobs.push(job);
    if (job.name !== "repair-brief") return Promise.resolve({ source: "rules", use: { name: job.name, source: "rules", calls: 0, tokens: 0, reason: "not in this test" } });
    const value = job.parse({ cause: "The new test misses a case", steps: ["Add the case"], issueKeys: ["unknown"] });
    return Promise.resolve({ source: "model", value, use: { name: job.name, source: "model", calls: 1, tokens: 5 } });
  }

  askText(): Promise<AgentAnswer<string>> {
    return Promise.resolve({ source: "rules", use: { name: "text", source: "rules", calls: 0, tokens: 0, reason: "not in this test" } });
  }
}

/** Collects the repair prompts and keeps the rest of the work. */
function repairPrompts(world: World): string[] {
  const prompts: string[] = [];
  const work = world.tirion;
  world.tirion = (request, prompt, call) => {
    if (isRepairPrompt(prompt)) prompts.push(prompt);
    return work(request, prompt, call);
  };
  return prompts;
}

describe("a red pull request", { timeout: 60_000 }, () => {
  it.each(["gate", "ci"] as const)("is repaired once when the %s is red, and the new head is merged", async (red) => {
    const world = newWorld();
    redUntilRepaired(world, red);
    expect(await world.run()).toEqual({ code: 0, err: [] });
    expect(world.state).toMatchObject({ creates: 1, merges: 1, tirionCalls: ["mutants", "repair"] });
    expect(world.requests[1]?.resumeSessionId).toBe("sess_1");
    expect(onMain(TEST_FILE)).toBe("kills\nrepaired");
    const [pull] = gatekeeper(world).pulls;
    const first = red === "gate" ? "the SonarQube quality gate did not pass" : "CI is not green";
    expect(pull).toMatchObject({ action: "merge", repair: `repaired once after: ${first}`, gate: { status: "passed" } });
    expect(pull?.checks).toEqual([{ name: "test", state: "passed" }]);
    expect(repairPush(world)).toBe("done");
    expect(world.lines.some((line) => line.endsWith("https://github.com/acme/shop/pull/1: repair fixed"))).toBe(true);

    const entries = world.ledger.entries();
    const report = buildReport(entries, nightOf(entries.at(-1)?.at ?? ""));
    expect(report.pulls).toMatchObject([{ state: "merged", repair: `repaired once after: ${first}` }]);
    expect(report.used.tirionRuns).toBe(2);
  });

  it("describes only the required checks, and is merged though a foreign check stays red", async () => {
    fork.clone.write("nightaudit.yml", `${CONFIG}requiredChecks: [test]\n`);
    const world = newWorld();
    redUntilRepaired(world, "ci");
    const own = world.checksOn;
    world.checksOn = (head) => [...own(head), { name: "foreign-lint", status: "COMPLETED", conclusion: "FAILURE" }];
    const prompts: string[] = [];
    const work = world.tirion;
    world.tirion = (request, prompt, call) => {
      if (isRepairPrompt(prompt)) prompts.push(prompt);
      return work(request, prompt, call);
    };
    expect(await world.run()).toEqual({ code: 0, err: [] });
    expect(world.state).toMatchObject({ merges: 1, tirionCalls: ["mutants", "repair"] });
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain("test");
    expect(prompts[0]).not.toContain("foreign-lint");
  });

  it("is not repaired when only a foreign check failed", async () => {
    fork.clone.write("nightaudit.yml", `${CONFIG}requiredChecks: [test]\n`);
    const world = newWorld();
    world.checks = [
      { name: "test", status: "COMPLETED", conclusion: "SUCCESS" },
      { name: "foreign-lint", status: "COMPLETED", conclusion: "FAILURE" },
    ];
    expect(await world.run()).toEqual({ code: 0, err: [] });
    expect(world.state).toMatchObject({ merges: 1, tirionCalls: ["mutants"] });
  });

  it("is parked when it is still red after the repair", async () => {
    const world = newWorld();
    redUntilRepaired(world, "ci");
    world.checksOn = () => [{ name: "test", status: "COMPLETED", conclusion: "FAILURE" }];
    expect(await world.run()).toEqual({ code: 0, err: [] });
    expect(world.state).toMatchObject({ creates: 1, merges: 0, tirionCalls: ["mutants", "repair"] });
    expect(parkedReason(world)).toContain("CI is not green (one repair was tried: CI is not green)");
    // The repair was pushed; there is no second one.
    expect(repairPush(world)).toBe("done");
    expect(world.fileAt(world.gh.pulls[0]?.headRefOid ?? "", TEST_FILE)).toBe("kills\nrepaired\n");
  });

  it("is parked when the repair changes the source", async () => {
    const world = newWorld();
    redUntilRepaired(world, "ci");
    repairWrites(world, SOURCE_FILE, "weak repaired\n");
    expect(await world.run()).toEqual({ code: 0, err: [] });
    expect(world.state).toMatchObject({ merges: 0, tirionCalls: ["mutants", "repair"] });
    expect(parkedReason(world)).toContain("CI is not green (one repair was tried: Tirion changed files that are not tests: src/price.ts)");
    expect(repairPush(world)).toBe("none");
  });

  it("is parked when the repair loses a kill", async () => {
    const world = newWorld();
    redUntilRepaired(world, "ci");
    repairWrites(world, TEST_FILE, "repaired\n");
    expect(await world.run()).toEqual({ code: 0, err: [] });
    expect(world.state).toMatchObject({ merges: 0, tirionCalls: ["mutants", "repair"] });
    expect(parkedReason(world)).toContain("(one repair was tried: mutants that were killed survive again: src/price.ts:1 Regex)");
  });

  it("is parked when the Tirion of the repair stops", async () => {
    const world = newWorld();
    redUntilRepaired(world, "ci");
    const work = world.tirion;
    world.tirion = (request, prompt, call) => (isRepairPrompt(prompt) ? parked("permission_fail", "asked") : work(request, prompt, call));
    expect(await world.run()).toEqual({ code: 0, err: [] });
    expect(parkedReason(world)).toContain("(one repair was tried: Tirion stopped (permission_fail): asked)");
  });

  it("throws a machine failure of the repair, so that a retry can repair", async () => {
    const world = newWorld();
    redUntilRepaired(world, "ci");
    const work = world.tirion;
    world.tirion = (request, prompt, call) => (isRepairPrompt(prompt) ? parked("connection-lost", "gone") : work(request, prompt, call));
    expect(await world.run()).toEqual({ code: 0, err: [] });
    expect(world.ledger.parked()).toMatchObject([{ stage: "gatekeeper", cause: "machine" }]);
    expect(world.ledger.effectStatus(`${sha}:mutator:repair`).state).toBe("started");
  });

  it("is not repaired without budget", async () => {
    const world = newWorld();
    redUntilRepaired(world, "ci");
    const work = world.tirion;
    world.tirion = async (request, prompt, call) => {
      // The first job uses up the minutes of the commit.
      await world.clock.sleep(26 * 60_000);
      return work(request, prompt, call);
    };
    expect(await world.run()).toEqual({ code: 0, err: [] });
    expect(world.state).toMatchObject({ merges: 0, tirionCalls: ["mutants"] });
    expect(parkedReason(world)).toContain(": CI is not green");
    expect(world.ledger.effectStatus(`${sha}:mutator:repair`).state).toBe("none");
  });

  it("goes back to Tirion with the brief of the repair agent, which the pull request and the report show", async () => {
    const world = newWorld();
    const agents = new RepairAgents();
    world.agents = agents;
    redUntilRepaired(world, "gate");
    const prompts = repairPrompts(world);
    expect(await world.run()).toEqual({ code: 0, err: [] });
    expect(world.state).toMatchObject({ merges: 1, tirionCalls: ["mutants", "repair"] });
    const job = agents.jobs.find(({ name }) => name === "repair-brief");
    expect(job?.input).toContain('"failedConditions":[{"metric":"new_coverage"');
    expect(prompts[0]).toContain('## Advice from the repair agent\n\n- Likely cause: "The new test misses a case"\n- Step 1: "Add the case"\n');
    expect(prompts[0]).toContain("## Failed conditions of the quality gate");
    const comments = world.gh.pulls[0]?.comments.map(({ body }) => body) ?? [];
    expect(comments.filter((body) => body.includes("back to Tirion for one repair"))).toHaveLength(1);
    expect(comments.join("\n")).toContain("- Likely cause: `The new test misses a case`");
    expect(world.ledger.effectStatus(`${sha}:mutator:repair`)).toMatchObject({ result: { brief: { cause: "The new test misses a case", use: { source: "model" } } } });

    const entries = world.ledger.entries();
    const report = buildReport(entries, nightOf(entries.at(-1)?.at ?? ""));
    expect(report.chains.items[0]?.links.map(({ label }) => label)).toContain("repair brief: model");
    expect(report.agentRows.find(({ name }) => name === "repair-brief")).toMatchObject({ commits: 1, model: 1 });
  });

  it("does the same as before without a model: the fixed prompt goes alone", async () => {
    const world = newWorld();
    redUntilRepaired(world, "gate");
    const prompts = repairPrompts(world);
    expect(await world.run()).toEqual({ code: 0, err: [] });
    expect(world.state).toMatchObject({ merges: 1, tirionCalls: ["mutants", "repair"] });
    expect(prompts[0]).not.toContain("repair agent");
    expect(world.ledger.effectStatus(`${sha}:mutator:repair`)).not.toMatchObject({ result: { brief: expect.anything() as unknown } });
    const comments = world.gh.pulls[0]?.comments.map(({ body }) => body) ?? [];
    expect(comments.find((body) => body.includes("back to Tirion for one repair"))).not.toContain("Advice");
    const entries = world.ledger.entries();
    const labels = buildReport(entries, nightOf(entries.at(-1)?.at ?? "")).chains.items[0]?.links.map(({ label }) => label) ?? [];
    expect(labels.filter((label) => label.startsWith("repair brief"))).toEqual([]);
  });

  it("is not repaired with repair: false", async () => {
    fork.clone.write("nightaudit.yml", `${CONFIG}repair: false\n`);
    const world = newWorld();
    redUntilRepaired(world, "gate");
    expect(await world.run()).toEqual({ code: 0, err: [] });
    expect(world.state).toMatchObject({ merges: 0, tirionCalls: ["mutants"] });
    expect(parkedReason(world)).toMatch(/: the SonarQube quality gate did not pass$/);
  });
});

/** Starts a run in its own process and returns the signal that ended it. */
async function runAndKill(event: string): Promise<NodeJS.Signals | null> {
  const child = spawn(process.execPath, [PROGRAM, fork.clone.dir, fork.origin, event, "red-ci"], { stdio: "ignore", timeout: 60_000 });
  const [, signal] = (await once(child, "exit")) as [number | null, NodeJS.Signals | null];
  return signal;
}

describe("a killed repair", { timeout: 120_000 }, () => {
  it.each(["tirion repair", "repair fixed", "repair pushed", "gh merge"])("killed at \"%s\" merges once", async (event) => {
    expect(await runAndKill(event)).toBe("SIGKILL");
    const world = newWorld();
    redUntilRepaired(world, "ci");
    expect(await world.run()).toEqual({ code: 0, err: [] });
    expect(world.lines[0]).toContain("continuing the interrupted run");
    expect(world.ledger.parked()).toEqual([]);
    expect(world.state).toMatchObject({ creates: 1, merges: 1 });
    expect(world.gh.pulls.map(({ state }) => state)).toEqual(["MERGED"]);
    expect(onMain(TEST_FILE)).toBe("kills\nrepaired");
    // No wait for the checks of the old head.
    expect(world.clock.sleeps.reduce((total, ms) => total + ms, 0)).toBeLessThan(CI_TIMEOUT_MS);
    const repairs = world.state.tirionCalls.filter((kind) => kind === "repair").length;
    expect(repairs).toBe(event === "tirion repair" ? 2 : 1);
    expect(fork.clone.run("worktree", "list").split("\n")).toHaveLength(1);
  });
});
