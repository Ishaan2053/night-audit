import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CommandError } from "../../src/git/command.ts";
import type { Fix, FixerResult } from "../../src/pipeline/types.ts";
import { buildReport } from "../../src/report/build.ts";
import { renderMarkdown } from "../../src/report/markdown.ts";
import { nightOf } from "../../src/report/night.ts";
import { TempFork } from "../replay/fork.ts";
import { CONFIG, DONE, FakeAdapter, FUZZ_FILE, isFuzzPrompt, parked, SOURCE_FILE, TEST_FILE, World, write } from "./world.ts";

const FUZZ_CONFIG = `${CONFIG}fuzz:\n  enabled: true\n`;

let fork: TempFork;
let world: World;
beforeEach(() => {
  fork = new TempFork();
  fork.clone.write("nightaudit.yml", FUZZ_CONFIG);
  world = new World(fork.clone.dir, fork.origin);
});
afterEach(() => {
  fork.remove();
});

/** Someone merges a commit with a weak line for the Mutator and a smell for the Analyst. */
function merge(): string {
  fork.pushToOrigin(SOURCE_FILE, "weak\nfine smell\n");
  return fork.clone.run("rev-parse", "HEAD");
}

async function run(): Promise<void> {
  expect(await world.run()).toEqual({ code: 0, err: [] });
}

function fixer(sha: string): FixerResult {
  const status = world.ledger.status(`${sha}:fixer`);
  if (status.state !== "done") throw new Error("the Fixer did not finish");
  return status.result as unknown as FixerResult;
}

function fuzzer(sha: string): Fix | undefined {
  return fixer(sha).fixes.find(({ source }) => source === "fuzzer");
}

function report(): string {
  const entries = world.ledger.entries();
  return renderMarkdown(buildReport(entries, nightOf(entries.at(-1)?.at ?? "")));
}

function reasons(): string[] {
  return world.ledger.parked().map(({ stage, reason }) => `${stage}: ${reason}`);
}

function fuzzLines(): string[] {
  return world.lines.filter((line) => line.includes("fixer: property tests"));
}

/** Changes what Tirion does for the property tests only. */
function onFuzz(work: (cwd: string) => void): void {
  const other = world.tirion;
  world.tirion = (request, prompt, call) => {
    if (!isFuzzPrompt(prompt)) return other(request, prompt, call);
    work(request.cwd);
    return { status: "done", sessionId: "sess_fuzz", finalText: "", attempts: 1, vortexReady: false };
  };
}

/** The other two fixes go on as without property tests. */
function expectOthersUnchanged(): void {
  expect(world.gh.pulls.slice(0, 2).map(({ headRefName, state }) => [headRefName.replace(/^.*-/, ""), state])).toEqual([
    ["mutator", "MERGED"],
    ["analyst", "OPEN"],
  ]);
}

describe("property tests in the Fixer", () => {
  it("are the last job, with the seed from the commit, and keep nothing when they hold", async () => {
    const sha = merge();
    await run();
    expect(reasons()).toEqual([]);
    expectOthersUnchanged();
    expect(world.gh.pulls).toHaveLength(2);
    expect(world.state.tirionCalls).toEqual(["mutants", "issues", "fuzz"]);
    expect(fuzzer(sha)).toEqual({ source: "fuzzer", state: "none", reason: "1 property held", sessions: ["sess_1"] });
    const prompt = readFileSync(world.requests.at(-1)?.promptFile ?? "", "utf8");
    expect(prompt).toContain(`seed: ${String(Number.parseInt(sha.slice(0, 7), 16))}`);
    expect(prompt).toContain(JSON.stringify(FUZZ_FILE));
    expect(fuzzLines()).toEqual([expect.stringMatching(new RegExp(`fixer: property tests for ${sha.slice(0, 7)}: 1 property held$`))]);
    expect(report()).toContain("## Property tests");
    expect(report()).toContain(`\`${sha.slice(0, 7)}\`: \`1 property held\``);
  });

  it("open a pull request that is never merged when a property fails twice", async () => {
    world.properties = "holds\nBUG sorted output\n";
    const sha = merge();
    await run();
    expectOthersUnchanged();
    const pull = world.gh.pulls[2];
    expect(pull).toMatchObject({ headRefName: `nightaudit/${sha.slice(0, 7)}-fuzzer`, state: "OPEN" });
    expect(world.gh.pulls.filter(({ headRefName }) => headRefName.endsWith("-fuzzer"))).toHaveLength(1);
    expect(world.state.merges).toBe(1);
    const body = world.gh.calls.filter((args) => args[1] === "create").map((args) => args.join("\n"))[2] ?? "";
    expect(body).toContain("Counterexample: [-1]");
    expect(body).toContain("fast-check");
    expect(body).toContain("never merged");
    expect(body).not.toContain("pnpm install");
    expect(world.fileAt(pull?.headRefOid ?? "", FUZZ_FILE)).toBe(world.properties);
    expect(fuzzer(sha)).toMatchObject({
      state: "suspected-bug",
      failures: [{ file: FUZZ_FILE, name: "BUG sorted output", output: "Counterexample: [-1]" }],
    });
    expect(fuzzer(sha)).not.toHaveProperty("failures.0.command");
    expect(reasons()).toEqual([
      expect.stringMatching(/^gatekeeper: .*suspected bug, property tests fail on the current code: test\/src\/price\.ts\.fuzz\.test\.ts: BUG sorted output$/),
    ]);
    expect(report()).toContain("Suspected bug: `test/src/price.ts.fuzz.test.ts: BUG sorted output`");
    expect(report()).toContain("suspected bug: BUG sorted output");
  });

  it.each([
    ["fail only once", "ONCE flaky\n", `not reproducible: ${FUZZ_FILE}: ONCE flaky failed once, then passed`],
    ["do not load", "NOLOAD\n", `a property test file did not load: ${FUZZ_FILE}`],
    ["do not run", "\n", "no property test ran"],
  ])("find nothing when they %s", async (_case, properties, reason) => {
    world.properties = properties;
    const sha = merge();
    await run();
    expect(reasons()).toEqual([]);
    expectOthersUnchanged();
    expect(world.gh.pulls).toHaveLength(2);
    expect(fuzzer(sha)).toMatchObject({ state: "none", reason });
    expect(fuzzLines()).toHaveLength(1);
  });

  it("find nothing when Tirion writes nothing", async () => {
    onFuzz(() => undefined);
    const sha = merge();
    await run();
    expect(fuzzer(sha)).toMatchObject({ state: "none", reason: "Tirion wrote no property tests", sessions: ["sess_fuzz"] });
  });

  it("find nothing when Tirion changes a source file", async () => {
    onFuzz((cwd) => {
      write(cwd, FUZZ_FILE, "BUG\n");
      write(cwd, SOURCE_FILE, "changed\n");
    });
    const sha = merge();
    await run();
    expect(reasons()).toEqual([]);
    expect(world.gh.pulls).toHaveLength(2);
    expect(fuzzer(sha)).toMatchObject({ state: "none", reason: `Tirion changed other files than the property tests: ${SOURCE_FILE}` });
  });

  it("find nothing when Tirion stops", async () => {
    const other = world.tirion;
    world.tirion = (request, prompt, call) => (isFuzzPrompt(prompt) ? parked("permission_fail", "denied") : other(request, prompt, call));
    const sha = merge();
    await run();
    expect(reasons()).toEqual([]);
    expect(fuzzer(sha)).toMatchObject({ state: "none", reason: "Tirion stopped (permission_fail): denied" });
  });

  it("find nothing when the library cannot be installed, and log it once", async () => {
    world.adapter = (dir) => {
      const adapter = new FakeAdapter(dir);
      adapter.prepareFuzz = () => Promise.reject(new CommandError("npm install", "failed (1)", "EXDEV: cross-device link not permitted"));
      return adapter;
    };
    const sha = merge();
    await run();
    expect(reasons()).toEqual([]);
    expectOthersUnchanged();
    expect(world.state.tirionCalls).toEqual(["mutants", "issues"]);
    expect(fuzzer(sha)).toMatchObject({ state: "none" });
    expect(fuzzer(sha)).toHaveProperty("reason", expect.stringContaining("npm install"));
    expect(fuzzLines()).toHaveLength(1);
  });

  it("find nothing when no time is left", async () => {
    fork.clone.write("nightaudit.yml", `${CONFIG}budgets:\n  minutesPerCommit: 1\nfuzz:\n  enabled: true\n`);
    const tirion = world.tirion;
    world.tirion = async (request, prompt, call) => {
      await world.clock.sleep(60_000);
      return tirion(request, prompt, call);
    };
    const sha = merge();
    await run();
    expect(fuzzer(sha)).toMatchObject({ state: "none", reason: "budget used up: minutes" });
    expect(world.state.tirionCalls).not.toContain("fuzz");
  });

  it("do not run after a suspected bug of the new tests", async () => {
    const other = world.tirion;
    world.tirion = (request, prompt, call) => {
      if (!prompt.includes("kill the surviving mutants")) return other(request, prompt, call);
      write(request.cwd, TEST_FILE, "BUG\n");
      return DONE;
    };
    const sha = merge();
    await run();
    expect(world.state.tirionCalls).not.toContain("fuzz");
    expect(fuzzer(sha)).toMatchObject({ state: "none", reason: "the new tests already found a suspected bug" });
  });

  it("are off by default: no third fix, no prompt and no report section", async () => {
    fork.clone.write("nightaudit.yml", CONFIG);
    const sha = merge();
    await run();
    expect(fixer(sha).fixes.map(({ source }) => source)).toEqual(["mutator", "analyst"]);
    expect(world.state.tirionCalls).toEqual(["mutants", "issues"]);
    expect(fuzzLines()).toEqual([]);
    expect(report()).not.toContain("Property tests");
  });
});
