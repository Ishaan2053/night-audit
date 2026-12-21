import { describe, expect, it } from "vitest";
import type { FileRanges, Mutant, MutationResult, RepoAdapter, TestCase } from "../../src/adapters/types.ts";
import { parseConfig } from "../../src/config/schema.ts";
import type { FixCheckout } from "../../src/pipeline/fix-checkout.ts";
import { checkReadyFix, type ReadyFix } from "../../src/pipeline/fix-checks.ts";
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
  failed?: TestCase[];
  lost?: string[];
  mutants?: Mutant[];
}

const FILES: FileRanges[] = [{ path: SOURCE, ranges: [{ start: 1, end: 2 }] }];

function jobFor(found: Found): FixJob {
  const results: Partial<StageResults> = {
    intake: { base: "base", author: "human", files: FILES } as StageResults["intake"],
    analyst: { issues: [] },
    mutator: {
      baseline: { flaky: [], failing: [] },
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
  const context = { deps: { config, ledger }, sha: "abc1234", key: "abc1234:fixer", attempt: 1 } as unknown as StageContext;
  const adapter = {
    isTestPath: (path: string) => path.startsWith("test/"),
    mutate: (): Promise<MutationResult> => Promise.resolve({ status: "tested", mutants: found.mutants ?? [], skipped: [] }),
  } as unknown as RepoAdapter;
  const checkout = {
    adapter,
    paths: () => Promise.resolve(found.paths ?? [TEST]),
    outsideOf: () => Promise.resolve(found.outside ?? []),
    changedTests: () => Promise.resolve(found.changedTests ?? []),
    test: () => Promise.resolve({ failed: found.failed ?? [], lost: found.lost ?? [] }),
  } as unknown as FixCheckout;
  const clock = new FakeClock();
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
