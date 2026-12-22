import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runRun } from "../../src/cli/run.ts";
import { readBeats, type Beat } from "../../src/heartbeat/beats.ts";
import { clockTime } from "../../src/heartbeat/format.ts";
import { runLogPath } from "../../src/heartbeat/heartbeat.ts";
import { buildReport } from "../../src/report/build.ts";
import { nightOf } from "../../src/report/night.ts";
import { LEDGER_FILE, openLedger } from "../../src/ledger/ledger.ts";
import { refuseApproval, WORKFLOW_FILE } from "../../src/pipeline/workflow.ts";
import { createRedactor, redactEntry } from "../../src/report/redact.ts";
import { SonarClient } from "../../src/sonar/client.ts";
import { SonarError } from "../../src/sonar/errors.ts";
import { TempFork } from "../replay/fork.ts";
import { TOKENS } from "../report/night-ledger.ts";
import { FakeSonar, PROJECT, TOKEN } from "../sonar/fake-sonar.ts";
import { BrokenInstall, CONFIG, DONE, FakeAdapter, parked, SOURCE_FILE, TEST_FILE, World, write } from "./world.ts";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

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

/** From now on, the provider refuses every start of Tirion for this long. */
function limitPlan(ms: number): void {
  const work = world.tirion;
  const end = world.clock.now().getTime() + ms;
  world.tirion = (request, prompt, call) =>
    world.clock.now().getTime() < end ? parked("failed", "weekly limit reached") : work(request, prompt, call);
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
      result: { base: sha, author: "human", files: [{ path: SOURCE_FILE, ranges: [{ start: 1, end: 2 }] }] },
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

  it("asks SonarQube again before the report, after its analysis of the merged fix", async () => {
    fork.clone.write("nightaudit.yml", `${CONFIG}merge: all\n`);
    merge("fine smell\n");
    world.issueState = () => (world.confirmAsked.length === 1 ? "open" : "closed");
    await run();
    expect(reasons()).toEqual([]);
    expect(world.confirmAsked).toEqual([["i1"], ["i1"]]);
    expect(world.analysed.at(-1)).toEqual({ target: { branch: "main" }, commit: world.gh.pulls[0]?.mergeCommit?.oid });
    const report = buildReport(world.ledger.entries(), nightOf(world.clock.now()));
    expect(report.issues).toMatchObject({ found: 1, confirmed: 1, waiting: 0 });
  });

  it.each(["minSeverity: CRITICAL", 'ignoreRules: ["typescript:S1"]'])("leaves out an issue by sonar.%s, and counts it", async (setting) => {
    // `CONFIG` ends in its `sonar` section.
    fork.clone.write("nightaudit.yml", `${CONFIG}  ${setting}\n`);
    const sha = merge("fine smell\n");
    await run();
    expect(reasons()).toEqual([]);
    expect(world.ledger.status(`${sha}:analyst`)).toMatchObject({ result: { issues: [], leftOut: 1 } });
    expect(world.requests).toEqual([]);
    const report = buildReport(world.ledger.entries(), nightOf(world.clock.now()));
    expect(report).toMatchObject({ issues: { found: 0 }, issuesLeftOut: 1 });
  });

  it("records no count when no issue is left out", async () => {
    fork.clone.write("nightaudit.yml", `${CONFIG}  minSeverity: MAJOR\n`);
    const sha = merge("fine smell\n");
    await run();
    const status = world.ledger.status(`${sha}:analyst`);
    expect(status).toMatchObject({ state: "done", result: { issues: [{ key: "i1" }] } });
    expect(status).not.toHaveProperty("result.leftOut");
  });

  describe("with scope.exclude", () => {
    const GENERATED = "src/generated/api.ts";
    beforeEach(() => {
      fork.clone.write("nightaudit.yml", `${CONFIG}scope:\n  exclude: ["src/generated/**"]\n`);
    });

    it("finds no code in scope in a commit that changes only excluded files", async () => {
      const sha = merge("weak\n", GENERATED);
      await run();
      expect(reasons()).toEqual([]);
      expect(world.ledger.status(`${sha}:intake`)).toMatchObject({ result: { files: [] } });
      expect(world.ledger.status(`${sha}:mutator`)).toMatchObject({ result: { counts: { killed: 0, survived: 0 }, used: { mutants: 0 } } });
      expect(world.ledger.status(`${sha}:gatekeeper`).state).toBe("done");
      expect(world.requests).toEqual([]);
      expect(world.analysed).toEqual([]);
    });

    it("neither mutates an excluded file nor names it to Tirion when the commit also changes others", async () => {
      const prompts: string[] = [];
      const work = world.tirion;
      world.tirion = (request, prompt, call) => {
        prompts.push(prompt);
        return work(request, prompt, call);
      };
      fork.pushFilesToOrigin({ [SOURCE_FILE]: "weak smell\n", [GENERATED]: "weak\n" });
      const sha = fork.clone.run("rev-parse", "HEAD");
      await run();
      expect(reasons()).toEqual([]);
      expect(world.ledger.status(`${sha}:intake`)).toMatchObject({ result: { files: [{ path: SOURCE_FILE }] } });
      expect(world.ledger.status(`${sha}:mutator`)).toMatchObject({
        result: { counts: { killed: 0, survived: 1 }, survivors: [{ file: SOURCE_FILE }] },
      });
      expect(prompts).toHaveLength(2);
      expect(prompts.filter((prompt) => prompt.includes(GENERATED))).toEqual([]);
    });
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

  it("gives the Reporter a new key when the first commit of a batch comes back", async () => {
    const sha = merge("fine\n");
    await run();
    for (let round = 2; round <= 3; round += 1) {
      const ledger = openLedger(join(fork.clone.dir, LEDGER_FILE));
      ledger.retry(sha, "gatekeeper");
      ledger.close();
      await run();
    }
    const keys = [`batch-${sha}`, `batch-${sha}-r2`, `batch-${sha}-r3`].map((id) => `${id}:reporter` as const);
    expect(keys.map((key) => world.ledger.status(key).state)).toEqual(["done", "done", "done"]);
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

describe("a failed step", () => {
  const RETRY_WAITS = [MINUTE, 5 * MINUTE, 15 * MINUTE];

  /** How often a stage was started, and how often it failed with another try to come. */
  function tries(sha: string, stage: string): { started: number; retrying: number } {
    const states = world.ledger.entries().flatMap((entry) => (entry.type === "step" && entry.key === `${sha}:${stage}` ? [entry.state] : []));
    const count = (state: string): number => states.filter((other) => other === state).length;
    return { started: count("started"), retrying: count("retrying") };
  }

  /** The first `failures` installations fail because of the machine. */
  function breakInstalls(failures: number): void {
    let adapters = 0;
    world.adapter = (dir) => {
      adapters += 1;
      return adapters <= failures ? new BrokenInstall(dir) : new FakeAdapter(dir);
    };
  }

  it("is tried again when an installation fails once", async () => {
    const sha = merge("weak\n");
    breakInstalls(1);
    await run();
    expect(reasons()).toEqual([]);
    expect(world.clock.sleeps).toEqual([MINUTE]);
    expect(tries(sha, "mutator")).toEqual({ started: 2, retrying: 1 });
    expect(world.ledger.status(`${sha}:gatekeeper`).state).toBe("done");
    expect(world.state.merges).toBe(1);
    expect(world.lines).toContainEqual(expect.stringMatching(/mutator: failed \(pnpm install .*EXDEV.*\); trying again in 1 min$/));
  });

  it("is parked after four tries, and gets new ones after a retry of the commit", async () => {
    const sha = merge("weak\n");
    breakInstalls(Infinity);
    await run();
    expect(world.clock.sleeps).toEqual(RETRY_WAITS);
    expect(tries(sha, "mutator")).toEqual({ started: 4, retrying: 3 });
    expect(world.ledger.parked()).toMatchObject([{ sha, stage: "mutator", cause: "machine", reason: expect.stringContaining("EXDEV") as string }]);

    const ledger = openLedger(join(fork.clone.dir, LEDGER_FILE));
    ledger.retry(sha, "mutator");
    ledger.close();
    await run();
    expect(world.clock.sleeps).toEqual([...RETRY_WAITS, ...RETRY_WAITS]);
    expect(tries(sha, "mutator")).toEqual({ started: 8, retrying: 6 });
  });

  it("is parked without waiting when SonarQube rejects the token", async () => {
    merge("weak\n");
    world.onAnalysis = () => {
      throw new SonarError("unauthorized", "SonarQube rejected the token");
    };
    await run();
    expect(world.clock.sleeps).toEqual([]);
    expect(world.ledger.parked()).toMatchObject([{ stage: "analyst", cause: "machine", reason: "SonarQube rejected the token" }]);
  });

  it("repeats no effect when the Gatekeeper is tried again", async () => {
    const sha = merge("weak\nfine smell\n");
    // The calls are for `main`, the first and the second pull request.
    world.onAnalysis = (call) => {
      if (call === 3) throw new SonarError("unavailable", "SonarQube does not answer");
    };
    await run();
    expect(reasons()).toEqual([]);
    expect(world.clock.sleeps).toEqual([MINUTE]);
    expect(tries(sha, "gatekeeper")).toEqual({ started: 2, retrying: 1 });
    expect(world.state).toMatchObject({ creates: 2, merges: 1 });
  });

  it("is the commit's failure when one of two problems is", async () => {
    merge("weak\nfine smell\n");
    world.gh.queueMerges = true;
    world.onAnalysis = (call) => {
      if (call === 3) throw new SonarError("unavailable", "SonarQube does not answer");
    };
    await run();
    expect(world.clock.sleeps).toEqual([]);
    expect(world.ledger.parked()).toMatchObject([
      { stage: "gatekeeper", cause: "commit", reason: expect.stringMatching(/not merged right away; .*does not answer/) as string },
    ]);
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
    ["removes an old test", "weak\n", (cwd: string) => { write(cwd, "test/old.test.ts", ""); }, "changed existing tests: test/old.test.ts: old test"],
    ["loosens an assertion", "weak\n", (cwd: string) => { write(cwd, "test/old.test.ts", "old\n"); write(cwd, TEST_FILE, "kills\n"); }, "changed existing tests: test/old.test.ts: old test"],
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

  it("parks the commit when a SonarQube fix edits a line of a test", async () => {
    fork.clone.write("nightaudit.yml", `${CONFIG}scope:\n  include: ["src/**", "test/**"]\n`);
    merge("old\n");
    await run();
    // The commit changed the test too, so its lines are among those that the fix may change.
    fork.pushFilesToOrigin({ [SOURCE_FILE]: "old\nfine smell\n", "test/old.test.ts": "old test\n" });
    world.tirion = ({ cwd }) => {
      write(cwd, SOURCE_FILE, "old\nfine\n");
      write(cwd, "test/old.test.ts", "loose test\n");
      return DONE;
    };
    await run();
    expect(reasons()).toEqual([expect.stringContaining("changed existing tests: test/old.test.ts: old test")]);
    expect(world.gh.pulls).toEqual([]);
  });

  it("merges tests that were appended to an existing file", async () => {
    merge("old\n");
    merge("old test\n", TEST_FILE);
    await run();
    merge("weak\n");
    world.tirion = ({ cwd }) => {
      write(cwd, TEST_FILE, "old test\nkills\n");
      return DONE;
    };
    await run();
    expect(reasons()).toEqual([]);
    expect(world.state).toMatchObject({ creates: 1, merges: 1 });
  });

  it("delivers an accepted attempt when the next one changes an old test", async () => {
    merge("old\n");
    merge("old test\n", "test/old.test.ts");
    await run();
    const sha = merge("hard\nweak\n");
    world.tirion = ({ cwd }, _prompt, call) => {
      write(cwd, TEST_FILE, `kills ${String(call)}\n`);
      if (call === 2) write(cwd, "test/old.test.ts", "loose test\n");
      return DONE;
    };
    await run();
    expect(world.ledger.status(`${sha}:fixer`)).toMatchObject({
      result: { fixes: [{ state: "ready", killed: [{ line: 2 }], note: expect.stringContaining("changed existing tests") as string }, {}] },
    });
    expect(world.state.merges).toBe(1);
    expect(fork.clone.run("--git-dir", fork.origin, "show", "main:test/old.test.ts")).toBe("old test");
  });

  it.each([
    ["parks the commit when the new tests lose a kill", "killed", [expect.stringContaining("the new tests kill fewer mutants than before")], 0],
    ["accepts a new survivor that could not be tested before", "error", [], 1],
  ] as const)("%s", async (_name, before, expected, merges) => {
    merge("weak\nweak\nfine\n");
    world.adapter = (dir) => {
      const adapter = new FakeAdapter(dir);
      const mutate = adapter.mutate.bind(adapter);
      adapter.mutate = async (files) => {
        const result = await mutate(files);
        if (result.status !== "tested") return result;
        // With the new tests, the first two mutants are killed and the third one survives.
        const third = result.mutants[0]?.status === "killed" ? "survived" : before;
        return { ...result, mutants: result.mutants.map((mutant) => (mutant.line === 3 ? { ...mutant, status: third } : mutant)) };
      };
      return adapter;
    };
    await run();
    expect(reasons()).toEqual(expected);
    expect(world.state).toMatchObject({ creates: merges, merges });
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

  it("waits out a plan limit of five hours, which does not count as runs", async () => {
    const sha = merge("weak\n");
    limitPlan(5 * HOUR);
    await run();
    expect(world.state.merges).toBe(1);
    expect(reasons()).toEqual([]);
    expect(world.ledger.status(`${sha}:fixer`)).toMatchObject({ result: { used: { tirionRuns: 1 } } });
    expect(new Set(world.requests.slice(1).map(({ resumeSessionId }) => resumeSessionId))).toEqual(new Set(["sess_1"]));
    const waits = world.lines.filter((line) => line.includes("trying again in"));
    expect(waits).toHaveLength(world.requests.length - 1);
    expect(waits.every((line) => line.includes("refused since 2026-12-18T20:00:00.000Z"))).toBe(true);
  });

  it.each([
    // After 0, 1, 6 and 21 minutes, then every 20 minutes, and once more at the end.
    ["six hours by default", CONFIG, 21, 6 * HOUR],
    ["one hour when configured", `${CONFIG}budgets:\n  planWaitHours: 1\n`, 6, HOUR],
    ["three short waits with 0", `${CONFIG}budgets:\n  planWaitHours: 0\n`, 4, 21 * MINUTE],
  ])("parks the commit when the plan limit lasts longer: %s", async (_name, config, tries, waited) => {
    fork.clone.write("nightaudit.yml", config);
    const sha = merge("weak\n");
    limitPlan(24 * HOUR);
    await run();
    expect(world.requests).toHaveLength(tries);
    expect(world.clock.sleeps.reduce((total, ms) => total + ms, 0)).toBe(waited);
    expect(reasons()).toEqual([expect.stringMatching(/^fixer: .*refused since 2026-12-18T20:00:00.000Z: weekly limit reached/)]);
    expect(world.ledger.status(`${sha}:gatekeeper`).state).toBe("none");
  });

  it("parks after the last wait of the step when the connection never comes back", async () => {
    merge("weak\n");
    world.tirion = () => parked("connection-lost", "no answer");
    await run();
    // Four tries of the step, each with Tirion's own four waits.
    const tirionWaits = [MINUTE, 5 * MINUTE, 15 * MINUTE, 30 * MINUTE];
    expect(world.requests).toHaveLength(20);
    expect(world.clock.sleeps).toEqual([
      ...tirionWaits,
      MINUTE,
      ...tirionWaits,
      5 * MINUTE,
      ...tirionWaits,
      15 * MINUTE,
      ...tirionWaits,
    ]);
    expect(world.lines.filter((line) => line.includes("fixer: failed"))).toHaveLength(3);
    expect(reasons()).toEqual([expect.stringMatching(/^fixer: .*connection-lost\): no answer/)]);
    expect(world.ledger.parked()).toMatchObject([{ cause: "machine" }]);
  });

  it("finishes the step when the connection comes back after the 1-minute wait of the step", async () => {
    const sha = merge("weak\n");
    const work = world.tirion;
    world.tirion = (request, prompt, call) => (call <= 5 ? parked("connection-lost", "no answer") : work(request, prompt, call));
    await run();
    expect(world.lines).toContainEqual(expect.stringMatching(/fixer: failed \(.*connection-lost.*\); trying again in 1 min$/));
    expect(world.ledger.status(`${sha}:fixer`).state).toBe("done");
    expect(world.ledger.parked()).toEqual([]);
    expect(world.state.merges).toBe(1);
  });

  it("merges the tests of the first fix when the connection is lost in the second", async () => {
    const sha = merge("weak\nfine smell\n");
    const work = world.tirion;
    world.tirion = (request, prompt, call) => (call === 1 ? work(request, prompt, call) : parked("connection-lost", "no answer"));
    await run();
    expect(world.ledger.status(`${sha}:fixer`)).toMatchObject({
      result: { fixes: [{ state: "ready" }, { source: "analyst", state: "parked", cause: "machine" }] },
    });
    expect(world.state).toMatchObject({ creates: 1, merges: 1 });
    expect(world.ledger.parked()).toMatchObject([{ stage: "gatekeeper", cause: "machine" }]);
    // Only the waits for the connection: the Gatekeeper cannot make the fix again.
    expect(world.clock.sleeps).toEqual([MINUTE, 5 * MINUTE, 15 * MINUTE, 30 * MINUTE]);
  });

  it.each([
    ["the installation for the second fix", "weak\nfine smell\n", 3, "EXDEV", [{ state: "ready" }, { state: "parked", cause: "machine" }]],
    ["nothing, as a control", "weak\nfine smell\n", 0, "", [{ state: "ready" }, { state: "ready" }]],
  ])("keeps the first fix after a failure of %s", async (_name, source, broken, reason, fixes) => {
    const sha = merge(source);
    let installs = 0;
    world.adapter = (dir) => {
      // The Mutator, the first and the second fix. Later ones only look at paths.
      installs += 1;
      return installs === broken ? new BrokenInstall(dir) : new FakeAdapter(dir);
    };
    await run();
    expect(world.ledger.status(`${sha}:fixer`)).toMatchObject({ result: { fixes } });
    expect(world.state.merges).toBe(1);
    expect(world.clock.sleeps).toEqual([]);
    expect(reasons().join()).toContain(reason);
  });

  it("opens no suspected bug for an old, untouched test that starts to fail next to good new tests", async () => {
    const sha = merge("weak\n");
    // As on pathe#14: the old test passed in the baseline and then ran into the time limit twice.
    world.adapter = (dir) => {
      const adapter = new FakeAdapter(dir);
      const runTests = adapter.runTests.bind(adapter);
      adapter.runTests = async () => {
        const { tests } = await runTests();
        if (!tests.some(({ file }) => file === TEST_FILE)) return { passed: true, tests };
        return { passed: false, tests: [...tests, { file: "test/glob.spec.ts", name: "slow", status: "failed", failure: "Test timed out in 5000ms" }] };
      };
      return adapter;
    };
    await run();
    expect(world.ledger.status(`${sha}:fixer`)).toMatchObject({ result: { fixes: [{ state: "ready", killed: [{ line: 1 }] }, {}] } });
    expect(world.lines).toContainEqual(expect.stringContaining("did not touch: test/glob.spec.ts: slow"));
    expect(world.state).toMatchObject({ creates: 1, merges: 1 });
    expect(reasons()).toEqual([]);
  });

  it("keeps the tests of an earlier attempt when the test run of a later one breaks", async () => {
    const sha = merge("hard\nweak\n");
    let detections = 0;
    world.adapter = (dir) => {
      const adapter = new FakeAdapter(dir);
      detections += 1;
      if (detections !== 2) return adapter;
      const runTests = adapter.runTests.bind(adapter);
      let runs = 0;
      adapter.runTests = () => {
        runs += 1;
        // Before the first attempt, after it, and after the second.
        return runs === 3 ? Promise.resolve({ passed: false, tests: [] }) : runTests();
      };
      return adapter;
    };
    world.tirion = ({ cwd }, _prompt, call) => {
      write(cwd, TEST_FILE, `kills ${String(call)}\n`);
      return DONE;
    };
    await run();
    expect(world.ledger.status(`${sha}:fixer`)).toMatchObject({
      result: { fixes: [{ state: "ready", killed: [{ line: 2 }], note: expect.stringContaining("without naming a failed test") as string }, {}] },
    });
    expect(world.state.merges).toBe(1);
  });

  it("leaves the commit to the next run when the time ends during the wait", async () => {
    merge("fine\n");
    await run();
    const waiting = merge("fine\nweak\n");
    const next = merge("fine\nweak\nfine\n");
    limitPlan(5 * HOUR);
    const start = world.clock.now().getTime();
    expect(await world.run({ hours: "2" })).toEqual({ code: 0, err: [] });
    expect(world.clock.now().getTime() - start).toBe(2 * HOUR);
    expect(reasons()).toEqual([]);
    expect(world.ledger.queue()).toEqual([waiting, next]);
    expect(world.ledger.status(`${waiting}:fixer`).state).toBe("started");
    expect(world.ledger.status(`${waiting}:gatekeeper`).state).toBe("none");
    expect(world.ledger.status(`${next}:intake`).state).toBe("none");
    expect(world.lines).toContainEqual(expect.stringContaining("fixer: left for the next run"));

    await run();
    expect(reasons()).toEqual([]);
    expect(world.ledger.queue()).toEqual([]);
    expect(world.state).toMatchObject({ creates: 1, merges: 1 });
  });

  it("keeps the tests of an earlier attempt when a later one is refused", async () => {
    const sha = merge("hard\nweak\n");
    const work = world.tirion;
    world.tirion = (request, prompt, call) => (call === 1 ? work(request, prompt, call) : parked("failed", "weekly limit reached"));
    await run();
    expect(world.ledger.status(`${sha}:fixer`)).toMatchObject({
      result: {
        fixes: [
          { state: "ready", killed: [{ line: 2 }], unkilled: [{ line: 1 }], note: expect.stringContaining("weekly limit reached") as string },
          { state: "none" },
        ],
      },
    });
    expect(world.state.merges).toBe(1);
    expect(reasons()).toEqual([]);
  });

  it.each([
    ["ready", "kills\n", 1],
    ["suspected-bug", "kills BUG\n", 0],
  ])("keeps a first fix that is %s when the second job is refused", async (state, tests, merges) => {
    const sha = merge("weak\nfine smell\n");
    world.tirion = ({ cwd }, prompt) => {
      if (!prompt.includes("kill the surviving mutants")) return parked("failed", "weekly limit reached");
      write(cwd, TEST_FILE, tests);
      return DONE;
    };
    await run();
    expect(world.ledger.status(`${sha}:fixer`)).toMatchObject({
      result: { fixes: [{ state }, { source: "analyst", state: "parked", cause: "machine" }] },
    });
    expect(world.state).toMatchObject({ creates: 1, merges });
    expect(reasons()).toEqual([expect.stringMatching(/^gatekeeper: .*weekly limit reached/)]);
  });

  it("parks the Fixer when the only job is refused", async () => {
    merge("fine smell\n");
    limitPlan(24 * HOUR);
    await run();
    expect(reasons()).toEqual([expect.stringMatching(/^fixer: .*weekly limit reached/)]);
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

describe("the evidence in the ledger", () => {
  const CHECKS = [{ name: "test", state: "passed" }];
  const PASSED = { status: "passed", conditions: [] };

  /** The fixes that the Fixer recorded. */
  function fixesOf(sha: string): Record<string, unknown>[] {
    const status = world.ledger.status(`${sha}:fixer`);
    return status.state === "done" ? (status.result as unknown as { fixes: Record<string, unknown>[] }).fixes : [];
  }

  /** The pull requests that the parked Gatekeeper recorded. */
  function parkedPulls(): Record<string, unknown>[] {
    const step = world.ledger.parked().find(({ stage }) => stage === "gatekeeper");
    return (step?.result as unknown as { pulls: Record<string, unknown>[] }).pulls;
  }

  it("has the session, the checks and the gate of a merged fix", async () => {
    const sha = merge("weak\n");
    await run();
    const [tests, issues] = fixesOf(sha);
    expect(tests).toMatchObject({ state: "ready", sessions: ["sess_1"] });
    expect(issues).toEqual({ source: "analyst", state: "none", reason: "nothing to fix" });
    expect(world.ledger.status(`${sha}:gatekeeper`)).toMatchObject({
      result: { pulls: [{ action: "merge", checks: CHECKS, gate: PASSED }] },
    });
  });

  it("has a session once when a second attempt uses it too", async () => {
    const sha = merge("hard\n");
    await run();
    expect(world.requests).toHaveLength(2);
    expect(fixesOf(sha)[0]).toMatchObject({ state: "none", sessions: ["sess_1"] });
  });

  it.each([
    ["in order", ["a", "b"], ["a", "b"]],
    ["with the one used last at the end", ["a", "b", "a"], ["b", "a"]],
    ["without a run that had none", ["a", undefined], ["a"]],
    ["not at all when there was none", [undefined], undefined],
  ])("has several sessions %s", async (_name, ids, sessions) => {
    fork.clone.write("nightaudit.yml", `${CONFIG}budgets:\n  maxAttemptsPerMutant: ${String(ids.length)}\n`);
    const sha = merge("hard\n");
    world.tirion = (_request, _prompt, call) => ({ ...DONE, sessionId: ids[call - 1] });
    await run();
    expect(world.requests).toHaveLength(ids.length);
    expect(fixesOf(sha)[0]?.["sessions"]).toEqual(sessions);
  });

  it("has the sessions of each fix apart, also of one that was refused", async () => {
    const sha = merge("weak\nfine smell\n");
    const work = world.tirion;
    world.tirion = (request, prompt, call) =>
      call === 1 ? work(request, prompt, call) : { ...parked("failed", "weekly limit reached"), sessionId: "sess_2" };
    await run();
    expect(fixesOf(sha)).toMatchObject([
      { state: "ready", sessions: ["sess_1"] },
      { state: "parked", sessions: ["sess_2"] },
    ]);
  });

  it("has the session of a suspected bug, and neither checks nor a gate", async () => {
    const sha = merge("weak\n");
    world.tirion = ({ cwd }) => {
      write(cwd, TEST_FILE, "kills BUG\n");
      return DONE;
    };
    await run();
    expect(fixesOf(sha)[0]).toMatchObject({
      state: "suspected-bug",
      sessions: ["sess_1"],
      failures: [{ file: TEST_FILE, name: "new", command: `pnpm install && pnpm exec vitest run ${TEST_FILE}` }],
    });
    const [pull] = parkedPulls();
    expect(pull).toMatchObject({ number: 1, action: "park" });
    expect(pull).not.toHaveProperty("checks");
    expect(pull).not.toHaveProperty("gate");
  });

  it("has the failed gate of a parked pull request", async () => {
    const sha = merge("weak\n");
    world.gate = "failed";
    world.conditions = [{ metric: "new_coverage", passed: false, actual: "10", threshold: "80" }];
    await run();
    expect(world.ledger.parked()).toMatchObject([{ sha, stage: "gatekeeper", cause: "commit" }]);
    expect(parkedPulls()).toMatchObject([
      { number: 1, action: "park", checks: CHECKS, gate: { status: "failed", conditions: world.conditions } },
    ]);
  });

  it("has no gate after red CI", async () => {
    merge("weak\n");
    world.checks = [{ name: "test", status: "COMPLETED", conclusion: "FAILURE" }];
    await run();
    const [pull] = parkedPulls();
    expect(pull).toMatchObject({ action: "park", checks: [{ name: "test", state: "failed" }] });
    expect(pull).not.toHaveProperty("gate");
  });

  it("has the checks that did not finish", async () => {
    merge("weak\n");
    world.checks = [{ name: "test", status: "IN_PROGRESS", conclusion: "" }];
    await run();
    const [pull] = parkedPulls();
    expect(pull).toMatchObject({ action: "park", checks: [{ name: "test", state: "pending" }] });
    expect(pull).not.toHaveProperty("gate");
  });

  it("has a merged pull request next to one that failed", async () => {
    merge("weak\nfine smell\n");
    world.onAnalysis = (call) => {
      if (call === 3) throw new SonarError("unauthorized", "SonarQube rejected the token");
    };
    await run();
    const pulls = parkedPulls();
    expect(pulls).toMatchObject([
      { source: "mutator", action: "merge", mergeCommit: expect.any(String) as string, checks: CHECKS, gate: PASSED },
      { source: "analyst", action: "park", reason: "SonarQube rejected the token", checks: CHECKS },
    ]);
    expect(pulls[1]).not.toHaveProperty("gate");
  });

  it("is redacted for the report when the Gatekeeper is parked", async () => {
    merge("weak\n");
    world.checks = [{ name: `test ${TOKENS.github}`, status: "COMPLETED", conclusion: "FAILURE" }];
    await run();
    const entries = world.ledger.entries().map((entry) => redactEntry(entry, createRedactor()));
    expect(entries).toContainEqual(
      expect.objectContaining({
        state: "parked",
        result: { pulls: [expect.objectContaining({ checks: [{ name: "test [redacted]", state: "failed" }] })] },
      }),
    );
    expect(JSON.stringify(entries)).not.toContain(TOKENS.github);
  });
});

describe("the Gatekeeper", () => {
  it.each([
    ["red CI", () => { world.checks = [{ name: "test", status: "COMPLETED", conclusion: "FAILURE" }]; }, "CI is not green"],
    ["a failed quality gate", () => { world.gate = "failed"; }, "quality gate did not pass"],
    ["a missing quality gate", () => { world.gate = "none"; }, "quality gate did not pass"],
  ])("does not merge with %s", async (_name, arrange, reason) => {
    merge("weak\n");
    arrange();
    await run();
    expect(reasons()).toEqual([expect.stringContaining(reason)]);
    expect(world.ledger.parked()).toMatchObject([{ stage: "gatekeeper", cause: "commit" }]);
    expect(world.clock.sleeps).toEqual([]);
    expect(world.gh.pulls).toMatchObject([{ state: "OPEN" }]);
  });

  it.each([
    ["never reports", []],
    ["never finishes", [{ name: "test", status: "IN_PROGRESS", conclusion: "" }]],
  ])("parks the commit after one wait when CI %s", async (_name, checks) => {
    const sha = merge("weak\n");
    world.checks = checks;
    await run();
    expect(world.ledger.parked()).toMatchObject([
      { sha, stage: "gatekeeper", cause: "machine", reason: expect.stringMatching(/CI did not finish on \w{7} within 30 minutes/) as string },
    ]);
    expect(world.clock.sleeps.reduce((total, ms) => total + ms, 0)).toBe(30 * MINUTE);
    expect(world.gh.pulls).toMatchObject([{ state: "OPEN" }]);
  });

  describe("with budgets.ciWaitMinutes", () => {
    const waited = (): number => world.clock.sleeps.reduce((total, ms) => total + ms, 0);
    let sonar: FakeSonar;
    beforeEach(async () => {
      sonar = new FakeSonar();
      await sonar.start();
    });
    afterEach(() => sonar.stop());

    it.each([
      [1, "1 minute"],
      [45, "45 minutes"],
    ])("waits %i min for CI, and the reason says so", async (minutes, text) => {
      fork.clone.write("nightaudit.yml", `${CONFIG}budgets:\n  ciWaitMinutes: ${String(minutes)}\n`);
      merge("weak\n");
      world.checks = [];
      await run();
      expect(reasons()).toEqual([expect.stringMatching(new RegExp(String.raw`^gatekeeper: .*CI did not finish on \w{7} within ${text}$`))]);
      expect(waited()).toBe(minutes * MINUTE);
    });

    it.each([
      ["analyst", "branch", "branch main"],
      ["gatekeeper", "pullRequest", "pull request"],
    ])("waits as long for SonarQube in the %s, and the reason says so", async (stage, kind, name) => {
      fork.clone.write("nightaudit.yml", `${CONFIG}budgets:\n  ciWaitMinutes: 45\n`);
      merge("weak\n");
      // The real client, with a SonarQube that never analyses the commit.
      const client = new SonarClient({ projectKey: PROJECT, token: TOKEN, clock: world.clock, baseUrl: sonar.url });
      const analysed = world.waitForAnalysis;
      world.waitForAnalysis = (target, commit, timeoutMs) =>
        kind in target ? client.waitForAnalysis(target, commit, timeoutMs) : analysed(target, commit, timeoutMs);
      await run();
      expect(reasons()).toEqual([expect.stringMatching(new RegExp(`^${stage}: .*SonarQube did not analyse .* on ${name}.* within 45 minutes: `))]);
      expect(world.ledger.parked()).toMatchObject([{ cause: "machine" }]);
      expect(waited()).toBe(45 * MINUTE);
    });
  });

  it("parks, never merges, a pull request whose checks were all skipped", async () => {
    const sha = merge("weak\n");
    world.checks = [
      { name: "test", status: "COMPLETED", conclusion: "SKIPPED" },
      { name: "lint", status: "COMPLETED", conclusion: "NEUTRAL" },
    ];
    await run();
    expect(world.ledger.parked()).toMatchObject([
      { sha, stage: "gatekeeper", cause: "commit", reason: expect.stringContaining("CI ran no check: every check was skipped") as string },
    ]);
    expect(world.clock.sleeps.reduce((total, ms) => total + ms, 0)).toBe(30 * MINUTE);
    expect(world.state.merges).toBe(0);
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

  describe("with requiredChecks", () => {
    const FOREIGN_RED = [
      { name: "test", status: "COMPLETED", conclusion: "SUCCESS" },
      { name: "lint", status: "COMPLETED", conclusion: "FAILURE" },
    ];

    function requireChecks(names: string): void {
      fork.clone.write("nightaudit.yml", `${CONFIG}requiredChecks: [${names}]\n`);
    }

    it("merges despite a foreign check that failed", async () => {
      requireChecks("test");
      merge("weak\n");
      world.checks = FOREIGN_RED;
      await run();
      expect(reasons()).toEqual([]);
      expect(world.state.merges).toBe(1);
      expect(world.gh.pulls).toMatchObject([{ state: "MERGED" }]);
    });

    it("is needed: without it, a foreign check that failed parks the commit", async () => {
      merge("weak\n");
      world.checks = FOREIGN_RED;
      await run();
      expect(reasons()).toEqual([expect.stringContaining("CI is not green")]);
      expect(world.gh.pulls).toMatchObject([{ state: "OPEN" }]);
    });

    it("parks the commit after one wait when a required check is missing, and names it", async () => {
      requireChecks("test, build");
      const sha = merge("weak\n");
      world.checks = FOREIGN_RED;
      await run();
      expect(world.ledger.parked()).toMatchObject([
        { sha, stage: "gatekeeper", reason: expect.stringMatching(/within 30 minutes; GitHub does not show the required checks build/) as string },
      ]);
      expect(world.clock.sleeps.reduce((total, ms) => total + ms, 0)).toBe(30 * MINUTE);
      expect(world.state.merges).toBe(0);
      expect(world.gh.pulls).toMatchObject([{ state: "OPEN" }]);
    });

    it("still needs the quality gate", async () => {
      requireChecks("test");
      merge("weak\n");
      world.checks = FOREIGN_RED;
      world.gate = "failed";
      await run();
      expect(reasons()).toEqual([expect.stringContaining("quality gate did not pass")]);
      expect(world.state.merges).toBe(0);
      expect(world.gh.pulls).toMatchObject([{ state: "OPEN" }]);
    });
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

describe("keeping the machine awake", () => {
  function startBeat(): Beat | undefined {
    return readBeats(fork.clone.dir, nightOf(world.clock.now())).find(({ event }) => event === "start");
  }

  function runLog(): string {
    return readFileSync(join(fork.clone.dir, runLogPath("reports", nightOf(world.clock.now()))), "utf8");
  }

  it("lasts until the planned end of a run with --hours, and is in the output and the run log", async () => {
    const end = new Date(world.clock.now().getTime() + 2 * HOUR);
    expect(await world.run({ hours: "2" })).toEqual({ code: 0, err: [] });
    expect(world.awakeUntil).toEqual([end]);
    expect(world.awakeStops).toBe(1);
    expect(world.lines).toContainEqual(expect.stringContaining(`keeping the machine awake until ${clockTime(end.toISOString())} (windows)`));
    expect(startBeat()?.awake).toBe("windows");
    expect(runLog()).toContain("- Kept the machine awake: windows\n");
  });

  it("says so when no tool was found", async () => {
    world.awakeMethod = "none";
    expect(await world.run({ hours: "1" })).toEqual({ code: 0, err: [] });
    expect(world.lines).toContainEqual(expect.stringContaining("could not keep the machine awake: no tool found"));
    expect(startBeat()?.awake).toBe("none");
    expect(runLog()).toContain("- Kept the machine awake: no: no tool found\n");
  });

  it("is off with keepAwake: false", async () => {
    fork.clone.write("nightaudit.yml", `${CONFIG}keepAwake: false\n`);
    expect(await world.run({ hours: "1" })).toEqual({ code: 0, err: [] });
    expect(world.awakeUntil).toEqual([]);
    expect(world.lines).not.toContainEqual(expect.stringContaining("awake"));
    expect(runLog()).toContain("- Kept the machine awake: off in nightaudit.yml\n");
  });

  it("starts nothing without --hours", async () => {
    merge("weak\n");
    await run();
    expect(world.awakeUntil).toEqual([]);
    expect(world.awakeStops).toBe(0);
    expect(startBeat()).toBeDefined();
    expect(startBeat()?.awake).toBeUndefined();
    expect(runLog()).not.toContain("awake");
  });
});
