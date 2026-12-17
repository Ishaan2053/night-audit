import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runRun } from "../../src/cli/run.ts";
import { LEDGER_FILE, openLedger } from "../../src/ledger/ledger.ts";
import { refuseApproval, WORKFLOW_FILE } from "../../src/pipeline/workflow.ts";
import { TempFork } from "../replay/fork.ts";
import { CONFIG, DONE, FakeAdapter, parked, SOURCE_FILE, TEST_FILE, World, write } from "./world.ts";

const MINUTE = 60_000;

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

/** Someone merges a commit that sets the source file. Returns its SHA. */
function merge(source: string, path = SOURCE_FILE): string {
  fork.pushToOrigin(path, source);
  return fork.clone.run("rev-parse", "HEAD");
}

async function run(): Promise<void> {
  expect(await world.run()).toEqual({ code: 0, err: [] });
}

function reasons(): string[] {
  return world.ledger.parked().map(({ stage, reason }) => `${stage}: ${reason}`);
}

describe("nightaudit run", () => {
  it("audits a commit, merges the new tests and leaves the source fix to a person", async () => {
    const sha = merge("weak\nfine smell\n");
    await run();
    expect(reasons()).toEqual([]);
    expect(world.ledger.status(`${sha}:intake`)).toMatchObject({
      result: { base: sha, agentAuthored: false, files: [{ path: SOURCE_FILE, ranges: [{ start: 1, end: 2 }] }] },
    });
    expect(world.ledger.status(`${sha}:mutator`)).toMatchObject({
      result: { counts: { killed: 1, survived: 1 }, used: { mutants: 2, tirionRuns: 0 } },
    });
    expect(world.ledger.status(`${sha}:gatekeeper`)).toMatchObject({
      result: { pulls: [{ source: "mutator", action: "merge" }, { source: "analyst", action: "leave-pr" }] },
    });
    const [tests, fix] = world.gh.pulls;
    expect([tests?.state, fix?.state]).toEqual(["MERGED", "OPEN"]);
    expect(fork.clone.run("diff", "--name-only", sha, tests?.headRefOid ?? "")).toBe(TEST_FILE);
    expect(fork.clone.run("diff", "--name-only", sha, fix?.headRefOid ?? "")).toBe(SOURCE_FILE);
    // `main` first, then each pull request at the commit that was pushed.
    expect(world.analysed).toEqual([
      { target: { branch: "main" }, commit: sha },
      { target: { pullRequest: 1 }, commit: tests?.headRefOid },
      { target: { pullRequest: 2 }, commit: fix?.headRefOid },
    ]);
    const [first] = world.ledger.entries().filter((entry) => entry.type === "step" && entry.key.endsWith(":reporter") && entry.state === "done");
    expect(first).toMatchObject({ result: { commits: 1, merged: 1, parked: 0 } });
  });

  it("does not audit its own merge, and says so when nothing was merged", async () => {
    merge("weak\n");
    await run();
    expect(world.state.merges).toBe(1);
    world.lines.length = 0;
    await run();
    expect(world.lines).toEqual([expect.stringContaining("nothing merged, nothing to audit")]);
  });

  it("parks a commit after a stage error and goes on with the next", async () => {
    merge("fine\n");
    await run();
    const bad = merge("fine\nbad\n");
    const good = merge("fine\nbad\nweak\n");
    let detections = 0;
    world.adapter = (dir) => {
      detections += 1;
      return detections === 1 ? undefined : new FakeAdapter(dir);
    };
    await run();
    expect(world.ledger.parked()).toMatchObject([{ sha: bad, stage: "mutator", reason: expect.stringContaining("no supported language") as string }]);
    expect(world.ledger.status(`${good}:gatekeeper`).state).toBe("done");
    expect(world.gh.pulls).toHaveLength(1);
  });

  it.each([
    ["warns when no mutant could be tested", "fine\nfine\n", 2, [expect.stringContaining("warning: the mutation tool could not test any of the 2 mutants")]],
    ["does not warn about one error among killed mutants", "fine\nfine\n", 1, []],
  ])("%s, and finishes the commit", async (_name, source, errors, warnings) => {
    const sha = merge(source);
    world.adapter = (dir) => {
      const adapter = new FakeAdapter(dir);
      const mutate = adapter.mutate.bind(adapter);
      adapter.mutate = async (files) => {
        const result = await mutate(files);
        const mutants = result.mutants.map((mutant, index) => (index < errors ? { ...mutant, status: "error" as const } : mutant));
        return { ...result, mutants };
      };
      return adapter;
    };
    await run();
    expect(world.lines.filter((line) => line.includes("warning:"))).toEqual(warnings);
    expect(reasons()).toEqual([]);
    expect(world.ledger.status(`${sha}:mutator`)).toMatchObject({ result: { counts: { errors, killed: 2 - errors } } });
    expect(world.ledger.status(`${sha}:gatekeeper`).state).toBe("done");
  });

  it("uses the line numbers of the current main for an older commit", async () => {
    merge("fine\n");
    await run();
    const older = merge("fine\nolder\n");
    merge("new\nnew\nfine\nolder\n");
    await run();
    expect(world.ledger.status(`${older}:intake`)).toMatchObject({ result: { files: [{ ranges: [{ start: 4, end: 4 }] }] } });
  });

  it("needs no tools for a commit outside the scope", async () => {
    merge("text\n", "docs/a.md");
    world.adapter = () => undefined;
    await run();
    expect(reasons()).toEqual([]);
    expect([world.analysed, world.requests, world.gh.pulls]).toEqual([[], [], []]);
  });

  it("ends cleanly when another run is alive", async () => {
    merge("weak\n");
    const ledger = openLedger(join(fork.clone.dir, LEDGER_FILE));
    try {
      await run();
    } finally {
      ledger.close();
    }
    expect(world.lines).toEqual([expect.stringContaining("A run is already active")]);
    expect(world.gh.calls).toEqual([]);
  });

  it.each([
    ["a damaged checkpoint", () => "{"],
    ["a checkpoint of another version", (text: string) => text.replace('"format":1', '"format":0')],
    ["a checkpoint of a deleted ledger", (text: string) => text.replace(/"shas":\["\w+/, '"shas":["gone').replace('"finished"', '"failed"')],
  ])("starts a new workflow after %s", async (_name, damage) => {
    merge("fine\n");
    await run();
    const file = join(fork.clone.dir, WORKFLOW_FILE);
    writeFileSync(file, damage(readFileSync(file, "utf8")));
    const next = merge("fine\nweak\n");
    await run();
    expect(world.ledger.lastAuditedSha()).toBe(next);
  });

  it("reports a setup problem and a wrong time limit", async () => {
    const err: string[] = [];
    const output = { out: () => undefined, err: (line: string) => err.push(line) };
    expect(await runRun(fork.upstream.dir, {}, {}, output)).toBe(1);
    for (const hours of ["0", "-1", "soon", "169"]) expect(await runRun(fork.clone.dir, {}, { hours }, output)).toBe(2);
    expect(err).toEqual([expect.stringContaining("file not found"), ...Array<unknown>(4).fill(expect.stringContaining("--hours"))]);
  });

  it("refuses every approval", () => {
    expect(refuseApproval()).toMatchObject({ approved: false });
  });
});

describe("the Fixer", () => {
  it("keeps a failing new test in a pull request that is not merged", async () => {
    merge("weak\n");
    world.tirion = ({ cwd }) => {
      write(cwd, TEST_FILE, "kills BUG\n");
      return DONE;
    };
    await run();
    expect(reasons()).toEqual([expect.stringContaining("suspected bug")]);
    expect(world.gh.pulls).toMatchObject([{ state: "OPEN" }]);
    expect(world.requests).toHaveLength(1);
    const create = world.gh.calls.find((args) => args[1] === "create") ?? [];
    expect(create.join("\n")).toContain("expected 1, got 2");
  });

  it("gives up on a mutant after the configured attempts", async () => {
    const sha = merge("hard\n");
    await run();
    expect(world.requests).toHaveLength(2);
    expect(world.gh.pulls).toEqual([]);
    expect(world.ledger.status(`${sha}:fixer`)).toMatchObject({
      result: { fixes: [{ state: "none", reason: expect.stringContaining("1 mutants unkilled, skipped") as string }, { state: "none" }] },
    });
  });

  it("delivers the tests that work when another mutant cannot be killed", async () => {
    const sha = merge("hard\nweak\n");
    await run();
    expect(world.ledger.status(`${sha}:fixer`)).toMatchObject({
      result: { fixes: [{ state: "ready", killed: [{ line: 2 }], unkilled: [{ line: 1 }] }, { state: "none" }] },
    });
    expect(world.state.merges).toBe(1);
  });

  it.each([
    ["changes a source file", "weak\n", (cwd: string) => { write(cwd, SOURCE_FILE, "strong\n"); }, "files that are not tests: src/price.ts"],
    ["removes an old test", "weak\n", (cwd: string) => { write(cwd, "test/old.test.ts", ""); }, "removed or skipped tests: test/old.test.ts: old"],
    ["fixes more than the lines of the commit", "old\nfine smell\n", (cwd: string) => { write(cwd, SOURCE_FILE, "other\nfine\n"); }, "more than the allowed lines: src/price.ts"],
    ["breaks a test with a fix", "old\nfine smell\n", (cwd: string) => { write(cwd, SOURCE_FILE, "old\nbroken\n"); }, "after the fix: test/old.test.ts: old"],
  ])("parks the commit when Tirion %s", async (_name, source, work, reason) => {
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
  });

  it("parks the commit when Tirion needs a permission", async () => {
    merge("weak\n");
    world.tirion = () => parked("permission_fail", "shell was refused");
    await run();
    expect(reasons()).toEqual([expect.stringContaining("permission_fail): shell was refused")]);
    expect(world.requests).toHaveLength(1);
  });

  it("waits after a rate limit and continues the same session", async () => {
    merge("weak\n");
    const work = world.tirion;
    world.tirion = (request, prompt, call) =>
      call <= 2 ? parked("failed", "provider returned HTTP 429") : work(request, prompt, call);
    await run();
    expect(world.state.merges).toBe(1);
    expect(world.clock.sleeps.slice(0, 2)).toEqual([MINUTE, 5 * MINUTE]);
    expect(world.requests.map(({ resumeSessionId }) => resumeSessionId)).toEqual([undefined, "sess_1", "sess_1"]);
  });

  it("gives up when the rate limit does not end, without starting again", async () => {
    merge("weak\n");
    world.tirion = () => parked("failed", "Too many requests");
    await run();
    expect(world.requests).toHaveLength(5);
    expect(reasons()).toEqual([expect.stringContaining("Too many requests")]);
  });

  it("stops when the time of the commit is used up", async () => {
    merge("hard\n");
    world.tirion = async () => {
      await world.clock.sleep(26 * MINUTE);
      return DONE;
    };
    await run();
    expect(world.requests).toMatchObject([{ timeoutSec: 750 }]);
    expect(reasons()).toEqual(["gatekeeper: budget used up: minutes"]);
  });
});

describe("the Gatekeeper", () => {
  it.each([
    ["red CI", () => { world.checks = [{ name: "test", status: "COMPLETED", conclusion: "FAILURE" }]; }, "CI is not green"],
    ["CI that never reports", () => { world.checks = []; }, "CI is not green"],
    ["a failed quality gate", () => { world.gate = "failed"; }, "quality gate did not pass"],
    ["a missing quality gate", () => { world.gate = "none"; }, "quality gate did not pass"],
  ])("does not merge with %s", async (_name, arrange, reason) => {
    merge("weak\n");
    arrange();
    await run();
    expect(reasons()).toEqual([expect.stringContaining(reason)]);
    expect(world.gh.pulls).toMatchObject([{ state: "OPEN" }]);
  });

  it("waits for checks that are still running", async () => {
    merge("weak\n");
    const check = { name: "test", status: "IN_PROGRESS", conclusion: "" };
    world.checks = [check];
    world.clock.onSleep = () => {
      if (world.clock.sleeps.length === 3) Object.assign(check, { status: "COMPLETED", conclusion: "SUCCESS" });
    };
    await run();
    expect(world.state.merges).toBe(1);
    expect(world.clock.sleeps).toHaveLength(3);
  });

  it("follows the merge policy none", async () => {
    fork.clone.write("nightaudit.yml", `${CONFIG}merge: none\n`);
    merge("weak\n");
    await run();
    expect(reasons()).toEqual([]);
    expect(world.gh.pulls).toMatchObject([{ state: "OPEN" }]);
  });

  it("still handles the second fix when the first one fails", async () => {
    merge("weak\nfine smell\n");
    world.gh.queueMerges = true;
    await run();
    expect(world.gh.pulls).toHaveLength(2);
    expect(reasons()).toEqual([expect.stringContaining("was not merged right away")]);
  });

  it("leaves the user's checkout alone", async () => {
    merge("weak\n");
    const before = fork.clone.run("rev-parse", "HEAD");
    await run();
    expect(fork.clone.run("rev-parse", "HEAD")).toBe(before);
    expect(existsSync(join(fork.clone.dir, TEST_FILE))).toBe(false);
  });
});
