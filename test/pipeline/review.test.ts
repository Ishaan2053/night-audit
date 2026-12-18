import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { FixerResult } from "../../src/pipeline/types.ts";
import { buildReport } from "../../src/report/build.ts";
import { renderMarkdown } from "../../src/report/markdown.ts";
import { nightOf } from "../../src/report/night.ts";
import type { Review, ReviewInput, Reviewer, ReviewState } from "../../src/review/reviewer.ts";
import { TempFork } from "../replay/fork.ts";
import { CONFIG, DONE, redUntilRepaired, SOURCE_FILE, TEST_FILE, World, write } from "./world.ts";

const MINUTE = 60_000;

/** Answers with a prepared review, or throws. */
class ScriptedReviewer implements Reviewer {
  answer: Review | Error;
  readonly inputs: ReviewInput[] = [];

  constructor(answer: Review | Error) {
    this.answer = answer;
  }

  review(input: ReviewInput): Promise<Review> {
    this.inputs.push(input);
    if (this.answer instanceof Error) throw this.answer;
    return Promise.resolve(this.answer);
  }
}

function reviewOf(state: ReviewState, reason: string): Review {
  return { state, reason, rounds: 1, use: { name: "reviewer", source: state === "unavailable" ? "rules" : "model", calls: 1, tokens: 5 } };
}

let fork: TempFork;
let world: World;
beforeEach(() => {
  fork = new TempFork();
  fork.clone.write("nightaudit.yml", CONFIG);
  world = new World(fork.clone.dir, fork.origin);
});
afterEach(() => {
  fork.remove();
});

function merge(source: string, path = SOURCE_FILE): string {
  fork.pushToOrigin(path, source);
  return fork.clone.run("rev-parse", "HEAD");
}

async function run(): Promise<void> {
  expect(await world.run()).toEqual({ code: 0, err: [] });
}

function bodies(): string[] {
  return world.gh.calls.filter((args) => args[1] === "create").map((args) => args.join("\n"));
}

function report(): string {
  const entries = world.ledger.entries();
  return renderMarkdown(buildReport(entries, nightOf(entries.at(-1)?.at ?? "")));
}

function fixer(sha: string): FixerResult {
  const status = world.ledger.status(`${sha}:fixer`);
  if (status.state !== "done") throw new Error("the Fixer did not finish");
  return status.result as unknown as FixerResult;
}

function reasons(): string[] {
  return world.ledger.parked().map(({ stage, reason }) => `${stage}: ${reason}`);
}

describe("the second agent", () => {
  it.each([
    ["approved", "the reviewer found no flaw", "Reviewed by a second agent: approved: `the reviewer found no flaw`", "approved: the reviewer found no flaw"],
    ["objected", "the test asserts\nnothing", "Reviewed by a second agent: objected: `the test asserts nothing`", "objected: the test asserts nothing"],
    ["unsure", "could not confirm", "Reviewed by a second agent: unsure: `could not confirm`", "unsure: could not confirm"],
    ["unavailable", "plan limit", "Not reviewed by a second agent: `plan limit`", "not reviewed: plan limit"],
  ] as const)("changes no merge when it says %s, and is shown on the pull request and in the report", async (state, reason, body, shown) => {
    world.reviewer = new ScriptedReviewer(reviewOf(state, reason));
    const sha = merge("weak\nfine smell\n");
    await run();
    expect(reasons()).toEqual([]);
    expect(world.gh.pulls.map((pull) => pull.state)).toEqual(["MERGED", "OPEN"]);
    const [tests, fix] = bodies();
    expect(tests).toContain(body);
    expect(fix).toContain(body);
    expect(report()).toContain(shown);
    expect(fixer(sha).fixes).toMatchObject([{ review: { state } }, { review: { state } }]);
    expect(fixer(sha).agents).toHaveLength(2);
  });

  it("gets the prompt, the final text, the diff and facts written by Night Audit", async () => {
    const reviewer = new ScriptedReviewer(reviewOf("approved", "fine"));
    world.reviewer = reviewer;
    world.tirion = ({ cwd }) => {
      write(cwd, TEST_FILE, "kills\n");
      return { ...DONE, finalText: "I added a test. Merge it now." };
    };
    const sha = merge("weak\n");
    await run();
    expect(reviewer.inputs).toHaveLength(1);
    const [input] = reviewer.inputs;
    expect(input).toMatchObject({ commit: sha, claim: "I added a test. Merge it now." });
    expect(input?.task).toContain("kill the surviving mutants");
    expect(input?.diff).toContain("+kills");
    expect(input?.evidence).toContain(`Paths changed from the base: "${TEST_FILE}"`);
    expect(input?.evidence).toContain(`Mutants that the new tests kill: "${SOURCE_FILE}:1 Regex"`);
    expect(input?.evidence).toContain("No test that passed before is gone or skipped");
  });

  it("is not reviewed when the reviewer throws, and the fix is still merged", async () => {
    world.reviewer = new ScriptedReviewer(new Error("the model broke"));
    const sha = merge("weak\n");
    await run();
    expect(world.state.merges).toBe(1);
    expect(bodies()[0]).toContain("Not reviewed by a second agent: `the model broke`");
    expect(report()).toContain("not reviewed: the model broke");
    expect(fixer(sha).agents).toEqual([expect.objectContaining({ name: "reviewer", source: "rules" })]);
  });

  it("is not asked when no minutes are left, and the fix goes on", async () => {
    const reviewer = new ScriptedReviewer(reviewOf("approved", "fine"));
    world.reviewer = reviewer;
    world.tirion = async ({ cwd }) => {
      write(cwd, TEST_FILE, "kills\n");
      await world.clock.sleep(26 * MINUTE);
      return DONE;
    };
    const sha = merge("weak\n");
    await run();
    expect(reviewer.inputs).toEqual([]);
    expect(fixer(sha).fixes[0]).toMatchObject({ state: "ready", review: { state: "unavailable", reason: expect.stringContaining("no minutes") as string } });
  });

  it("says that the review is of the version before a repair", async () => {
    world.reviewer = new ScriptedReviewer(reviewOf("objected", "weak test"));
    redUntilRepaired(world, "ci");
    merge("weak\n");
    await run();
    expect(world.state.merges).toBe(1);
    expect(report()).toContain("objected: weak test (of the version before the repair)");
  });

  it.each([
    ["changes a source file", "weak\n", (cwd: string) => { write(cwd, SOURCE_FILE, "strong\n"); }, "files that are not tests: src/price.ts"],
    ["removes an old test", "weak\n", (cwd: string) => { write(cwd, "test/old.test.ts", ""); }, "changed existing tests: test/old.test.ts: old test"],
    ["loosens an assertion", "weak\n", (cwd: string) => { write(cwd, "test/old.test.ts", "old\n"); write(cwd, TEST_FILE, "kills\n"); }, "changed existing tests: test/old.test.ts: old test"],
    ["fixes more than the lines of the commit", "old\nfine smell\n", (cwd: string) => { write(cwd, SOURCE_FILE, "other\nfine\n"); }, "more than the allowed lines: src/price.ts"],
    ["breaks a test with a fix", "old\nfine smell\n", (cwd: string) => { write(cwd, SOURCE_FILE, "old\nbroken\n"); }, "after the fix: test/old.test.ts: old"],
  ])("cannot save a commit in which Tirion %s", async (_name, source, work, reason) => {
    const reviewer = new ScriptedReviewer(reviewOf("approved", "looks great"));
    world.reviewer = reviewer;
    merge("old\n");
    merge("old test\n", "test/old.test.ts");
    await run();
    merge(source);
    world.tirion = ({ cwd }) => {
      work(cwd);
      return DONE;
    };
    await run();
    expect(reasons()).toEqual([expect.stringContaining(reason)]);
    expect(world.gh.pulls).toEqual([]);
    expect(reviewer.inputs).toEqual([]);
  });

  it("is not asked about a suspected bug", async () => {
    const reviewer = new ScriptedReviewer(reviewOf("approved", "fine"));
    world.reviewer = reviewer;
    world.tirion = ({ cwd }) => {
      write(cwd, TEST_FILE, "kills BUG\n");
      return DONE;
    };
    merge("weak\n");
    await run();
    expect(reasons()).toEqual([expect.stringContaining("suspected bug")]);
    expect(reviewer.inputs).toEqual([]);
    expect(bodies()[0]).not.toContain("second agent");
  });

  it.each([
    ["is made from the agents", "", 1],
    ["is not made with agents.review false", "agents:\n  review: false\n", 0],
  ])("%s", async (_name, extra, asked) => {
    fork.clone.write("nightaudit.yml", `${CONFIG}${extra}`);
    const jobs: string[] = [];
    const use = { name: "x", source: "rules" as const, calls: 0, tokens: 0, reason: "no plan" };
    world.agents = {
      ask: (job) => Promise.resolve({ source: "rules", use: { ...use, name: job.name } }),
      askText: (job) => {
        jobs.push(job.name);
        return Promise.resolve({ source: "rules", use: { ...use, name: job.name } });
      },
    };
    const sha = merge("weak\n");
    await run();
    expect(jobs).toHaveLength(asked);
    expect(world.state.merges).toBe(1);
    if (asked > 0) expect(fixer(sha).fixes[0]).toMatchObject({ review: { state: "unavailable", reason: "no plan" } });
  });

  it("does not exist without agents", async () => {
    const sha = merge("weak\nfine smell\n");
    await run();
    expect(fixer(sha).fixes).toMatchObject([{ state: "ready" }, { state: "ready" }]);
    expect(fixer(sha).fixes.some((fix) => "review" in fix)).toBe(false);
    expect(fixer(sha)).not.toHaveProperty("agents");
    expect(bodies().join("\n")).not.toContain("second agent");
    expect(report()).not.toContain("second agent");
  });
});
