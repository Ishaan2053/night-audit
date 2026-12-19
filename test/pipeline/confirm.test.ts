import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parseConfig } from "../../src/config/schema.ts";
import type { LedgerEntry } from "../../src/ledger/entries.ts";
import { openLedger, type Ledger } from "../../src/ledger/ledger.ts";
import { confirmationKey, confirmFixes, type ConfirmDeps } from "../../src/pipeline/confirm.ts";
import { buildReport } from "../../src/report/build.ts";
import { facts, isQuiet, needsSection } from "../../src/report/content.ts";
import { headline } from "../../src/report/headline.ts";
import { nightOf, previousNight } from "../../src/report/night.ts";
import { renderSlack } from "../../src/report/slack.ts";
import type { IssueState } from "../../src/sonar/client.ts";
import type { SonarHotspot } from "../../src/sonar/hotspots.ts";
import type { SonarIssue } from "../../src/sonar/issues.ts";
import { issueUrl } from "../../src/sonar/links.ts";
import { done, entry, pull } from "../report/night-ledger.ts";
import { FakeClock } from "../replay/fork.ts";

const SHA = "1".repeat(40);
const DAY_MS = 24 * 60 * 60_000;
const config = parseConfig({ repo: "acme/shop", sonar: { organization: "acme", projectKey: "acme_shop" } });

function issue(key: string, line: number): SonarIssue {
  return { key, rule: "typescript:S1", message: "Smells", severity: "MAJOR", type: "CODE_SMELL", path: "src/price.ts", lines: { start: line, end: line }, related: [] };
}

const ISSUES = [issue("K1", 3), issue("K2", 4), issue("K3", 5)];
const READY = { state: "ready", branch: "nightaudit/a", head: "c".repeat(40), killed: [], unkilled: [], note: "" };
const HOTSPOT: SonarHotspot = {
  key: "H1",
  rule: "typescript:S2068",
  message: "Password",
  vulnerabilityProbability: "HIGH",
  securityCategory: "auth",
  path: "src/price.ts",
  lines: { start: 4, end: 4 },
  url: "https://sonarcloud.io/security_hotspots?id=acme_shop&hotspots=H1",
};

/** One commit whose SonarQube fix for three issues was merged at `at`. */
function mergedNight(at: string, merged = true): LedgerEntry[] {
  const intake = { subject: "Add tax", author: "human", base: "b".repeat(40), files: [] };
  return [
    entry({ type: "queued", sha: SHA }, at),
    done(`${SHA}:intake`, intake, at),
    done(`${SHA}:analyst`, { issues: ISSUES, hotspots: [HOTSPOT] }, at),
    done(`${SHA}:mutator`, { baseline: { flaky: [], failing: [] }, counts: { killed: 0, survived: 0, flakyKills: 0, errors: 0, unattributed: 0 }, survivors: [], skipped: [], used: { minutes: 1, mutants: 0, tirionRuns: 0 } }, at),
    done(`${SHA}:fixer`, { fixes: [{ source: "analyst", ...READY, issues: ISSUES }], used: { minutes: 2, mutants: 0, tirionRuns: 1 } }, at),
    done(`${SHA}:analyst:pr`, pull(5), at),
    ...(merged ? [done(`${SHA}:analyst:merge`, { number: 5, mergeCommit: "d".repeat(40) }, at)] : []),
    done(`${SHA}:gatekeeper`, { pulls: [] }, at),
  ];
}

let dir: string;
let ledger: Ledger;
let clock: FakeClock;
let states: Record<string, IssueState>;
let asked: string[][];
let failure: Error | undefined;
let lines: string[];

function open(entries: readonly LedgerEntry[]): void {
  const file = join(dir, "ledger.jsonl");
  writeFileSync(file, entries.map((item) => `${JSON.stringify(item)}\n`).join(""));
  ledger = openLedger(file, { now: () => clock.now() });
}

function deps(): ConfirmDeps {
  const sonar: ConfirmDeps["sonar"] = {
    issueStates: (keys) => {
      asked.push([...keys]);
      if (failure !== undefined) return Promise.reject(failure);
      return Promise.resolve(new Map(keys.map((key) => [key, states[key] ?? "unknown"])));
    },
    newHotspots: () => Promise.resolve([]),
    waitForAnalysis: () => Promise.reject(new Error("not used")),
    newIssues: () => Promise.reject(new Error("not used")),
    qualityGate: () => Promise.reject(new Error("not used")),
  };
  return { ledger, sonar, clock, config, log: (line) => lines.push(line) };
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "nightaudit-confirm-"));
  clock = new FakeClock();
  states = { K1: "closed", K2: "open" };
  asked = [];
  failure = undefined;
  lines = [];
});

afterEach(() => {
  ledger.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("confirmFixes", () => {
  it("records closed, still open and unknown, and asks once per night", async () => {
    open(mergedNight(clock.now().toISOString()));
    await confirmFixes(deps());
    await confirmFixes(deps());
    expect(asked).toEqual([["K1", "K2", "K3"]]);
    const night = nightOf(clock.now());
    const answers = ["K1", "K2", "K3"].map((key) => ledger.effectStatus(confirmationKey(night, key)));
    expect(answers).toMatchObject([
      { state: "done", result: { state: "closed", sha: SHA, merged: night, rule: "typescript:S1", path: "src/price.ts", line: 3, url: issueUrl("acme_shop", "K1") } },
      { state: "done", result: { state: "open" } },
      { state: "done", result: { state: "unknown" } },
    ]);
  });

  it("asks again the night after, but not about an issue confirmed closed", async () => {
    open(mergedNight(clock.now().toISOString()));
    await confirmFixes(deps());
    clock.skip(DAY_MS);
    await confirmFixes(deps());
    expect(asked).toEqual([["K1", "K2", "K3"], ["K2", "K3"]]);
  });

  it("does not ask about a fix merged two nights ago, or one that was not merged", async () => {
    open(mergedNight(clock.now().toISOString()));
    clock.skip(2 * DAY_MS);
    await confirmFixes(deps());
    ledger.close();
    clock = new FakeClock();
    open(mergedNight(clock.now().toISOString(), false));
    await confirmFixes(deps());
    expect(asked).toEqual([]);
  });

  it("records nothing without an answer, so the next run asks again", async () => {
    open(mergedNight(clock.now().toISOString()));
    failure = new Error("no answer from SonarQube");
    await confirmFixes(deps());
    expect(ledger.effectStatus(confirmationKey(nightOf(clock.now()), "K1")).state).toBe("none");
    expect(lines).toEqual(["reporter: SonarQube was not asked about the fixed issues: no answer from SonarQube"]);
    failure = undefined;
    await confirmFixes(deps());
    expect(asked).toHaveLength(2);
  });
});

describe("the report", () => {
  it("says which fixes SonarQube confirmed closed; an open answer on the night of the merge waits", async () => {
    open(mergedNight(clock.now().toISOString()));
    await confirmFixes(deps());
    const report = buildReport(ledger.entries(), nightOf(clock.now()));
    expect(report.issues).toEqual({ found: 3, confirmed: 1, waiting: 2, before: { closed: 0, open: 0 } });
    expect(report.openIssues).toEqual([]);
    expect(facts(report).issues.value).toBe("3 found, 1 fixed and confirmed closed by SonarQube, 2 waiting");
  });

  it("puts an issue still open the night after its merge under Needs you, with its link", async () => {
    open(mergedNight(clock.now().toISOString()));
    await confirmFixes(deps());
    clock.skip(DAY_MS);
    await confirmFixes(deps());
    const night = nightOf(clock.now());
    expect(previousNight(night)).toBe(nightOf(new Date(clock.now().getTime() - DAY_MS)));
    const report = buildReport(ledger.entries(), night);
    expect(report.openIssues).toEqual([{ key: "K2", sha: "1111111", rule: "typescript:S1", path: "src/price.ts", line: 4, url: issueUrl("acme_shop", "K2") }]);
    expect(report.issues.before).toEqual({ closed: 0, open: 1 });
    expect(isQuiet(report)).toBe(false);
    expect(facts(report).issues.value).toBe(
      "0 found, 0 fixed and confirmed closed by SonarQube, 0 waiting; of the fixes merged the night before, 0 confirmed closed, 1 still open",
    );
    expect(needsSection(report)?.items[0]?.line).toEqual([
      "SonarQube issue still open after its fix: ",
      { text: "K2", url: issueUrl("acme_shop", "K2") },
      " ",
      { code: "typescript:S1" },
      " at ",
      { code: "src/price.ts:4" },
      " from ",
      { code: "1111111" },
    ]);
    expect(headline(report)).toBe("1 item needs you: 1 SonarQube issue still open.");
    // The report of the night of the merge is built again the same way: it now has the closed answer only.
    expect(buildReport(ledger.entries(), previousNight(night)).issues.confirmed).toBe(1);
  });

  it("lists new security hotspots under Needs you for a person", () => {
    open(mergedNight(clock.now().toISOString()));
    const report = buildReport(ledger.entries(), nightOf(clock.now()));
    expect(report.hotspots).toEqual([
      { key: "H1", sha: "1111111", rule: "typescript:S2068", vulnerabilityProbability: "HIGH", path: "src/price.ts", line: 4, url: HOTSPOT.url },
    ]);
    const needs = needsSection(report);
    expect(needs?.intro).toContain("Night Audit does not ask Tirion to change it");
    expect(needs?.items.at(-1)?.line).toEqual([
      "Security hotspot to review: ",
      { text: "H1", url: HOTSPOT.url },
      " (high probability) ",
      { code: "typescript:S2068" },
      " at ",
      { code: "src/price.ts:4" },
      " in ",
      { code: "1111111" },
    ]);
    const slack = JSON.stringify(renderSlack(report, undefined).blocks);
    expect(slack).toContain("Security hotspot to review: <https://sonarcloud.io/security_hotspots?id=acme_shop&amp;hotspots=H1|H1> (high probability)");
    expect(headline(report)).toContain("1 security hotspot");
  });
});
