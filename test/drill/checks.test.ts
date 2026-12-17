import { describe, expect, it } from "vitest";
import { checkDrill, renderChecks, type DrillEvidence } from "../../src/drill/checks.ts";
import type { PullRequest } from "../../src/git/github.ts";
import type { LedgerEntry } from "../../src/ledger/entries.ts";

const SHA = "abc1234def";
const BRANCH = "nightaudit/abc1234-mutator";
const AT = "2026-12-18T20:00:00.000Z";

function step(stage: string, state: "started" | "done"): LedgerEntry {
  const common = { at: AT, type: "step", key: `${SHA}:${stage}` } as const;
  return state === "done" ? { ...common, state, result: {} } : { ...common, state };
}

const pr: LedgerEntry = { at: AT, type: "effect", key: `${SHA}:mutator:pr`, state: "done", result: {} };
const pull = (number: number): PullRequest => ({ number, url: "", branch: BRANCH, headSha: "h", state: "OPEN" });

const killed = [step("intake", "started"), step("intake", "done"), step("fixer", "started")];
const good: DrillEvidence = {
  killed,
  finished: [...killed, step("fixer", "started"), step("fixer", "done"), pr],
  step: `${SHA}:fixer`,
  exitCode: 0,
  queue: [],
  pulls: new Map([[BRANCH, [pull(1)]]]),
};

function failures(change: Partial<DrillEvidence>): string[] {
  return checkDrill({ ...good, ...change }).filter(({ passed }) => !passed).map(({ name }) => name);
}

describe("checkDrill", () => {
  it("passes when only the interrupted step started again", () => {
    expect(failures({})).toEqual([]);
    const table = renderChecks(checkDrill(good));
    expect(table).toHaveLength(8);
    expect(table.join("\n")).toContain("1 steps finished before the kill, none ran again; 1 steps ran after it");
    expect(table.at(-1)).toBe("Drill: PASS");
  });

  it("does not take a failed try for a finished step", () => {
    const retrying: LedgerEntry = { at: AT, type: "step", key: `${SHA}:fixer`, state: "retrying", reason: "disk full" };
    const retry: LedgerEntry = { at: AT, type: "retry", sha: SHA, from: "fixer" };
    const before = [...killed.slice(0, 2), step("fixer", "started"), retrying, step("fixer", "started")];
    const evidence = { killed: before, finished: [...before, step("fixer", "started"), retrying, step("fixer", "started"), step("fixer", "done"), pr, retry] };
    expect(failures(evidence)).toEqual([]);
    expect(renderChecks(checkDrill({ ...good, ...evidence })).join("\n")).toContain("1 steps finished before the kill");
  });

  it.each<[string, Partial<DrillEvidence>, string]>([
    ["the kill came too late", { killed: [...killed, step("fixer", "done")] }, "Killed during the Fixer stage"],
    ["the second run failed", { exitCode: 1 }, "The restarted run finished the work"],
    ["a commit is left", { queue: [SHA] }, "The restarted run finished the work"],
    ["a finished step started again", { finished: [...good.finished, step("intake", "started")] }, "No finished step ran twice"],
    ["an effect was recorded twice", { finished: [...good.finished, { ...pr, key: `${SHA}:mutator:push` }, { ...pr, key: `${SHA}:mutator:push` }] }, "No external effect happened twice"],
    ["a branch has two pull requests", { pulls: new Map([[BRANCH, [pull(1), pull(2)]]]) }, "No duplicate pull request"],
    ["the ledger does not know a pull request", { finished: good.finished.slice(0, -1) }, "No duplicate pull request"],
  ])("fails when %s", (_name, change, check) => {
    expect(failures(change)).toEqual([check]);
    expect(renderChecks(checkDrill({ ...good, ...change })).at(-1)).toBe("Drill: FAIL");
  });
});
