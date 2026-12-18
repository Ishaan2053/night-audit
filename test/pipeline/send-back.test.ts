import { spawn } from "node:child_process";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { FixerResult } from "../../src/pipeline/types.ts";
import { buildReport } from "../../src/report/build.ts";
import { renderMarkdown } from "../../src/report/markdown.ts";
import { nightOf } from "../../src/report/night.ts";
import type { TirionRun } from "../../src/tirion/run.ts";
import { TempFork } from "../replay/fork.ts";
import { CONFIG, DONE, isReviewPrompt, parked, reviewOf, ReviewerScript, SOURCE_FILE, TEST_FILE, World, write } from "./world.ts";

const PROGRAM = fileURLToPath(new URL("pipeline-process.ts", import.meta.url));
const SECOND: TirionRun = { ...DONE, sessionId: "sess_2", finalText: "I made the test stronger." };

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

/** A World in which the reviewer gives `answers`, and Tirion answers an objection with `answer`. */
function newWorld(answer: (cwd: string) => TirionRun, ...answers: Parameters<typeof reviewOf>[]): { world: World; reviewer: ReviewerScript } {
  const world = new World(fork.clone.dir, fork.origin);
  const reviewer = new ReviewerScript(...answers.map(([state, reason]) => reviewOf(state, reason)));
  world.reviewer = reviewer;
  const work = world.tirion;
  world.tirion = (request, prompt, call) => (isReviewPrompt(prompt) ? answer(request.cwd) : work(request, prompt, call));
  return { world, reviewer };
}

function strengthens(cwd: string): TirionRun {
  write(cwd, TEST_FILE, "kills\nstronger\n");
  return SECOND;
}

function onMain(path: string): string {
  return fork.clone.run("--git-dir", fork.origin, "show", `main:${path}`);
}

function fixer(world: World): FixerResult {
  const status = world.ledger.status(`${sha}:fixer`);
  if (status.state !== "done") throw new Error("the Fixer did not finish");
  return status.result as unknown as FixerResult;
}

function report(world: World): string {
  const entries = world.ledger.entries();
  return renderMarkdown(buildReport(entries, nightOf(entries.at(-1)?.at ?? "")));
}

function body(world: World): string {
  return world.gh.calls.filter((args) => args[1] === "create").map((args) => args.join("\n")).join("\n");
}

async function run(world: World): Promise<void> {
  expect(await world.run()).toEqual({ code: 0, err: [] });
}

/** The first version was pushed and merged, with the first objection. */
function expectFirstVersion(world: World): void {
  expect(world.state).toMatchObject({ creates: 1, merges: 1 });
  expect(onMain(TEST_FILE)).toBe("kills");
  expect(world.ledger.parked()).toEqual([]);
  const [tests] = fixer(world).fixes;
  expect(tests).toMatchObject({ state: "ready", review: { state: "objected", reason: "weak test", rounds: 1 } });
  expect(body(world)).toContain("Reviewed by a second agent: objected: `weak test`");
}

describe("an objection of the second agent", { timeout: 60_000 }, () => {
  it("sends the fix back once, in the same session, and the approved new head is merged", async () => {
    const { world, reviewer } = newWorld(strengthens, ["objected", "weak test"], ["approved", "fine now"]);
    await run(world);
    expect(world.state).toMatchObject({ creates: 1, merges: 1, tirionCalls: ["mutants", "review"] });
    expect(world.requests[1]?.resumeSessionId).toBe("sess_1");
    expect(world.requests[1]?.promptFile).toMatch(/-mutator-review\.md$/);
    expect(onMain(TEST_FILE)).toBe("kills\nstronger");
    expect(world.gh.pulls[0]?.headRefOid).toBe((fixer(world).fixes[0] as { head?: string } | undefined)?.head);
    expect(reviewer.inputs).toHaveLength(2);
    expect(reviewer.inputs[1]).toMatchObject({ claim: SECOND.finalText });
    expect(reviewer.inputs[1]?.diff).toContain("+stronger");
    const result = fixer(world);
    expect(result.fixes[0]).toMatchObject({
      state: "ready",
      sessions: ["sess_1", "sess_2"],
      killed: [{ file: SOURCE_FILE, line: 1 }],
      unkilled: [],
      review: { state: "approved", reason: "fine now", rounds: 2 },
    });
    expect(result.agents).toHaveLength(2);
    expect(report(world)).toContain("approved: fine now (after one send-back)");
  });

  it("sends the fix back only once, and a second objection stays visible on a merged pull request", async () => {
    const { world, reviewer } = newWorld(strengthens, ["objected", "weak test"], ["objected", "still weak"]);
    await run(world);
    expect(world.state).toMatchObject({ creates: 1, merges: 1, tirionCalls: ["mutants", "review"] });
    expect(reviewer.inputs).toHaveLength(2);
    expect(world.gh.pulls.map(({ state }) => state)).toEqual(["MERGED"]);
    expect(body(world)).toContain("Reviewed by a second agent: objected: `still weak`");
    expect(body(world)).toContain("after an earlier objection");
    expect(report(world)).toContain("objected: still weak (after one send-back)");
    expect(fixer(world).fixes[0]).toMatchObject({ review: { state: "objected", rounds: 2 } });
    expect(fixer(world).agents).toHaveLength(2);
  });

  it.each([
    ["changes a source file", (cwd: string) => { write(cwd, SOURCE_FILE, "weak strong\n"); }],
    ["loosens the test so that the mutant survives", (cwd: string) => { write(cwd, TEST_FILE, "nothing\n"); }],
  ])("pushes the first head when the second round %s", async (_name, change) => {
    const { world, reviewer } = newWorld((cwd) => {
      change(cwd);
      return SECOND;
    }, ["objected", "weak test"]);
    await run(world);
    expect(world.state.tirionCalls).toEqual(["mutants", "review"]);
    expect(reviewer.inputs).toHaveLength(1);
    expectFirstVersion(world);
    expect(fixer(world).fixes[0]).toMatchObject({ sessions: ["sess_1"] });
  });

  it.each([
    ["changes nothing", () => ({ ...DONE, finalText: "The test is fine." }), ["mutants", "review"]],
    ["stops", () => parked("permission_fail", "asked"), ["mutants", "review"]],
    ["loses the connection", () => parked("connection-lost", "gone"), ["mutants", "review", "review", "review", "review", "review"]],
  ])("pushes the first head when Tirion %s", async (_name, answer, calls) => {
    const { world } = newWorld(answer, ["objected", "weak test"]);
    await run(world);
    expect(world.state.tirionCalls).toEqual(calls);
    expectFirstVersion(world);
  });

  it("does not send the fix back without budget", async () => {
    const { world } = newWorld(strengthens, ["objected", "weak test"]);
    const work = world.tirion;
    // The first job uses up the Tirion runs of the commit.
    world.tirion = async (request, prompt, call) => ({ ...(await work(request, prompt, call)), attempts: 10 });
    await run(world);
    expect(world.state.tirionCalls).toEqual(["mutants"]);
    expectFirstVersion(world);
  });

  it("is not sent back when the reviewer approves", async () => {
    const { world } = newWorld(strengthens, ["approved", "fine"]);
    await run(world);
    expect(world.state.tirionCalls).toEqual(["mutants"]);
    expect(fixer(world).fixes[0]).toMatchObject({ review: { state: "approved", rounds: 1 } });
  });
});

describe("a kill during the second round", { timeout: 120_000 }, () => {
  it("runs the Fixer again and ends with one pull request", async () => {
    const child = spawn(process.execPath, [PROGRAM, fork.clone.dir, fork.origin, "tirion review", "review-objects"], { stdio: "ignore", timeout: 60_000 });
    const [, signal] = (await once(child, "exit")) as [number | null, NodeJS.Signals | null];
    expect(signal).toBe("SIGKILL");
    const { world } = newWorld(strengthens, ["objected", "weak test"], ["approved", "fine now"]);
    await run(world);
    expect(world.lines[0]).toContain("continuing the interrupted run");
    expect(world.state).toMatchObject({ creates: 1, merges: 1, tirionCalls: ["mutants", "review", "mutants", "review"] });
    expect(world.gh.pulls.map(({ state }) => state)).toEqual(["MERGED"]);
    expect(onMain(TEST_FILE)).toBe("kills\nstronger");
    expect(fork.clone.run("worktree", "list").split("\n")).toHaveLength(1);
  });
});
