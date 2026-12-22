import { describe, expect, it } from "vitest";
import type { Baseline, FileRanges, Mutant, MutationResult, RepoAdapter, TestCase } from "../../src/adapters/types.ts";
import { parseConfig } from "../../src/config/schema.ts";
import type { FixCheckout } from "../../src/pipeline/fix-checkout.ts";
import { checkIssueFix, checkNewTests, checkReadyFix, type ReadyFix } from "../../src/pipeline/fix-checks.ts";
import type { FixJob } from "../../src/pipeline/fixer.ts";
import type { TestProblem } from "../../src/pipeline/test-rules.ts";
import { Meter } from "../../src/pipeline/meter.ts";
import type { StageContext, StageResults } from "../../src/pipeline/types.ts";
import { FakeClock } from "../replay/fork.ts";

const SOURCE = "src/price.ts";
const TEST = "test/price.test.ts";

function mutant(line: number, status: Mutant["status"]): Mutant {
  return { file: SOURCE, line, mutator: "Regex", status, replacement: "/x/", killedBy: [] };
}

/** What the fake checkout finds after the changed fix. */
interface Found {
  paths?: string[];
  outside?: string[];
  changedTests?: TestProblem[];
  /** The same in every run of the suite. */
  failed?: TestCase[];
  lost?: string[];
  /** One entry for each run of the suite, instead of `failed` and `lost`. One run too many fails. */
  runs?: { failed?: TestCase[]; lost?: string[] }[];
  baseline?: Baseline;
  mutants?: Mutant[];
  /** Gets the lines of the log. */
  log?: string[];
}

const RUN_MINUTES = 2;

const FILES: FileRanges[] = [{ path: SOURCE, ranges: [{ start: 1, end: 2 }] }];

function jobFor(found: Found): FixJob {
  const results: Partial<StageResults> = {
    intake: { base: "base", author: "human", files: FILES } as StageResults["intake"],
    analyst: { issues: [] },
    mutator: {
      baseline: found.baseline ?? { flaky: [], failing: [] },
      counts: { killed: 0, survived: 2, flakyKills: 0, errors: 0, unattributed: 0 },
      survivors: [mutant(1, "survived"), mutant(2, "survived")],
      skipped: [],
      used: { minutes: 0, mutants: 2, tirionRuns: 0 },
    },
  };
  const ledger = {
    status: (key: string) => ({ state: "done", result: results[key.split(":")[1] as keyof StageResults] }),
  };
  const config = parseConfig({ repo: "acme/shop", sonar: { organization: "acme", projectKey: "acme_shop" } });
  const log = (line: string): void => void found.log?.push(line);
  const clock = new FakeClock();
  let runs = 0;
  const test = async (): Promise<{ failed: TestCase[]; lost: string[] }> => {
    await clock.sleep(RUN_MINUTES * 60_000);
    const run = found.runs === undefined ? found : found.runs[runs];
    runs += 1;
    if (run === undefined) throw new Error("the suite ran too often");
    return { failed: run.failed ?? [], lost: run.lost ?? [] };
  };
  const context = { deps: { config, ledger, log }, sha: "abc1234", key: "abc1234:fixer", attempt: 1 } as unknown as StageContext;
  const adapter = {
    isTestPath: (path: string) => path.startsWith("test/"),
    mutate: (): Promise<MutationResult> => Promise.resolve({ status: "tested", mutants: found.mutants ?? [], skipped: [] }),
  } as unknown as RepoAdapter;
  const checkout = {
    adapter,
    paths: () => Promise.resolve(found.paths ?? [TEST]),
    outsideOf: () => Promise.resolve(found.outside ?? []),
    changedTests: () => Promise.resolve(found.changedTests ?? []),
    test,
  } as unknown as FixCheckout;
  const meter = new Meter({ minutes: 60, mutants: 100, tirionRuns: 10 }, { minutes: 0, mutants: 0, tirionRuns: 0 }, clock);
  return { context, checkout, branch: "nightaudit/abc1234-mutator", base: "base", meter, sessions: [], accepted: { prompt: "", finalText: "" } };
}

const TESTS: ReadyFix = {
  source: "mutator",
  state: "ready",
  branch: "nightaudit/abc1234-mutator",
  head: "h1",
  killed: [mutant(1, "survived")],
  unkilled: [mutant(2, "survived")],
  issues: [],
  note: "",
};
const ISSUES: ReadyFix = { ...TESTS, source: "analyst", killed: [], unkilled: [] };

const NEW: TestCase = { file: TEST, name: "new", status: "failed", failure: "expected 1, got 2" };
const OLD: TestCase = { file: "test/glob.spec.ts", name: "old", status: "failed", failure: "Test timed out in 5000ms" };

function killedBy(line: number, ...tests: TestCase[]): Mutant {
  return { ...mutant(line, "killed"), killedBy: tests.map(({ file, name }) => ({ file, name })) };
}

describe("checkNewTests", () => {
  const KILLS = [killedBy(1, NEW), mutant(2, "survived")];
  const TESTED = { state: "tested", head: "h1", survivors: [mutant(2, "survived")] };

  it("runs the suite once when no test fails", async () => {
    const log: string[] = [];
    const job = jobFor({ runs: [{}], mutants: KILLS, log });
    expect(await checkNewTests(job, "h1")).toEqual(TESTED);
    expect(job.meter.used.minutes).toBe(RUN_MINUTES);
    expect(log).toEqual([]);
  });

  it("runs the suite once when the baseline explains the failures", async () => {
    const other = { ...OLD, name: "other" };
    const job = jobFor({ runs: [{ failed: [OLD, other] }], baseline: { flaky: [OLD], failing: [other] }, mutants: KILLS });
    expect(await checkNewTests(job, "h1")).toEqual(TESTED);
  });

  it("suspects a bug when a new test fails twice, within the budget of the commit", async () => {
    const job = jobFor({ runs: [{ failed: [NEW] }, { failed: [NEW] }] });
    expect(await checkNewTests(job, "h1")).toEqual({ state: "suspected-bug", head: "h1", failures: [NEW] });
    expect(job.meter.used.minutes).toBe(2 * RUN_MINUTES);
  });

  it("names only the test that failed twice in a changed file as a suspected bug", async () => {
    const once = { ...NEW, name: "once" };
    const job = jobFor({ runs: [{ failed: [OLD, once, NEW] }, { failed: [OLD, NEW] }] });
    expect(await checkNewTests(job, "h1")).toEqual({ state: "suspected-bug", head: "h1", failures: [NEW] });
  });

  it.each([
    ["first", [{ failed: [NEW] }, {}]],
    ["second", [{ failed: [OLD] }, { failed: [OLD, NEW] }]],
  ])("stops when a test in a changed file fails only in the %s run", async (_run, runs) => {
    expect(await checkNewTests(jobFor({ runs }), "h1")).toEqual({
      state: "stopped",
      reason: `tests in changed files are unstable, they failed in one of two runs: ${TEST}: new`,
    });
  });

  it.each([
    ["both runs", [{ failed: [OLD] }, { failed: [OLD] }]],
    ["one run", [{ failed: [OLD] }, {}]],
  ])("accepts new tests when an untouched test fails in %s, and logs it once", async (_title, runs) => {
    const log: string[] = [];
    expect(await checkNewTests(jobFor({ runs, mutants: KILLS, log }), "h1")).toEqual(TESTED);
    expect(log).toEqual(["fixer: ignored failing tests in files that the new tests did not touch: test/glob.spec.ts: old"]);
  });

  it("does not credit the new tests with a kill of an untouched failing test", async () => {
    const job = jobFor({ failed: [OLD], mutants: [killedBy(1, OLD), killedBy(2, NEW)] });
    expect(await checkNewTests(job, "h1")).toEqual({ state: "tested", head: "h1", survivors: [mutant(1, "survived")] });
  });

  it("does not count a mutant that was no survivor before as lost when only an unstable test kills it", async () => {
    const job = jobFor({ failed: [OLD], mutants: [...KILLS, killedBy(3, OLD)] });
    expect(await checkNewTests(job, "h1")).toEqual(TESTED);
  });

  it.each([
    ["first", [{ failed: [NEW], lost: ["test/a.test.ts: a"] }, { failed: [NEW] }]],
    ["second", [{ failed: [NEW] }, { failed: [NEW], lost: ["test/a.test.ts: a"] }]],
  ])("stops when a test is gone in the %s run", async (_run, runs) => {
    expect(await checkNewTests(jobFor({ runs }), "h1")).toEqual({
      state: "stopped",
      reason: "Tirion removed or skipped tests: test/a.test.ts: a",
    });
  });
});

describe("checkIssueFix", () => {
  it("refuses a fix when an existing test fails in both runs", async () => {
    const job = jobFor({ paths: [SOURCE], runs: [{ failed: [OLD] }, { failed: [OLD] }] });
    expect(await checkIssueFix(job, "h1")).toEqual({
      ok: false,
      reason: "tests fail or are gone after the fix: test/glob.spec.ts: old",
    });
    expect(job.meter.used.minutes).toBe(2 * RUN_MINUTES);
  });

  it("accepts a fix when the failed test passes in the second run", async () => {
    expect(await checkIssueFix(jobFor({ paths: [SOURCE], runs: [{ failed: [OLD] }, {}] }), "h1")).toEqual({ ok: true });
  });

  it("refuses a fix when the failed test is gone in the second run", async () => {
    const runs = [{ failed: [OLD] }, { lost: ["test/glob.spec.ts: old"] }];
    expect(await checkIssueFix(jobFor({ paths: [SOURCE], runs }), "h1")).toMatchObject({ ok: false });
  });

  it("runs the suite once when only known failures fail", async () => {
    const job = jobFor({ paths: [SOURCE], runs: [{ failed: [OLD] }], baseline: { flaky: [], failing: [OLD] } });
    expect(await checkIssueFix(job, "h1")).toEqual({ ok: true });
  });
});

describe("checkReadyFix", () => {
  it("accepts a good change of new tests and returns the survivors", async () => {
    const job = jobFor({ mutants: [mutant(1, "killed"), mutant(2, "survived")] });
    expect(await checkReadyFix(job, TESTS, "h2")).toEqual({ ok: true, survivors: [mutant(2, "survived")] });
  });

  it("refuses new tests that change a source file", async () => {
    const job = jobFor({ paths: [TEST, SOURCE] });
    expect(await checkReadyFix(job, TESTS, "h2")).toEqual({ ok: false, reason: `Tirion changed files that are not tests: ${SOURCE}` });
  });

  it("refuses a loosened test", async () => {
    const job = jobFor({ changedTests: [{ where: "test/old.test.ts: 3" }] });
    expect(await checkReadyFix(job, TESTS, "h2")).toEqual({ ok: false, reason: "Tirion changed existing tests: test/old.test.ts: 3" });
  });

  it("names refused code in new tests", async () => {
    const job = jobFor({ changedTests: [{ where: "test/new.test.ts: vi.stubGlobal(a)", construct: "vi.stubGlobal" }] });
    expect(await checkReadyFix(job, TESTS, "h2")).toEqual({
      ok: false,
      reason: "Tirion used vi.stubGlobal, which new tests may not use: test/new.test.ts: vi.stubGlobal(a)",
    });
  });

  it("refuses a change that loses a kill", async () => {
    const job = jobFor({ mutants: [mutant(1, "survived"), mutant(2, "survived")] });
    expect(await checkReadyFix(job, TESTS, "h2")).toEqual({
      ok: false,
      reason: `mutants that were killed survive again: ${SOURCE}:1 Regex`,
    });
  });

  it("refuses new tests that fail on the current code", async () => {
    const job = jobFor({ failed: [{ file: TEST, name: "new", status: "failed" }] });
    expect(await checkReadyFix(job, TESTS, "h2")).toEqual({ ok: false, reason: `new tests fail on the current code: ${TEST}: new` });
  });

  it("checks a fix of issues by its own rules, without survivors", async () => {
    expect(await checkReadyFix(jobFor({ paths: [SOURCE] }), ISSUES, "h2")).toEqual({ ok: true, survivors: [] });
    expect(await checkReadyFix(jobFor({ outside: ["README.md"] }), ISSUES, "h2")).toEqual({
      ok: false,
      reason: "Tirion changed more than the allowed lines: README.md",
    });
    expect(await checkReadyFix(jobFor({ lost: [`${TEST}: old`] }), ISSUES, "h2")).toEqual({
      ok: false,
      reason: `tests fail or are gone after the fix: ${TEST}: old`,
    });
  });
});
