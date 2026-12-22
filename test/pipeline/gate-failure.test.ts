import { describe, expect, it } from "vitest";
import type { PullRequestChecks } from "../../src/git/github.ts";
import { collectFailure, jobOf, logExcerpt, type FailureDeps } from "../../src/pipeline/gate-failure.ts";
import { createRedactor } from "../../src/report/redact.ts";
import type { GateCondition, QualityGate } from "../../src/sonar/client.ts";
import { SonarError } from "../../src/sonar/errors.ts";
import type { SonarIssue } from "../../src/sonar/issues.ts";
import { TOKENS } from "../report/night-ledger.ts";

const HEAD = "a".repeat(40);
const JOB_URL = "https://github.com/acme/shop/actions/runs/7/job/42";
const redact = createRedactor();

const FAILED: GateCondition = { metric: "new_coverage", passed: false, actual: "10", threshold: "80" };
const ISSUE: SonarIssue = {
  key: "i1",
  rule: "typescript:S1",
  message: "Smells",
  severity: "MAJOR",
  type: "CODE_SMELL",
  path: "src/price.ts",
  lines: { start: 1, end: 1 },
  related: [],
};

describe("logExcerpt", () => {
  it("ends at the last error line and drops the timestamps", () => {
    const log = [
      "\uFEFF2026-12-18T20:00:00.1234567Z Run pnpm test",
      "2026-12-18T20:00:01.0000000Z ##[error]first",
      "2026-12-18T20:00:02.0000000Z FAIL test/price.test.ts",
      "2026-12-18T20:00:03.0000000Z ##[error]Process completed with exit code 1.",
      "2026-12-18T20:00:04.0000000Z Post job cleanup.",
      "",
    ].join("\r\n");
    expect(logExcerpt(log, redact)).toBe("Run pnpm test\n##[error]first\nFAIL test/price.test.ts\n##[error]Process completed with exit code 1.");
  });

  it("is the end of the log without an error line, at most 80 lines", () => {
    const log = Array.from({ length: 100 }, (_, index) => `line ${String(index + 1)}`).join("\n");
    const excerpt = logExcerpt(`${log}\n`, redact).split("\n");
    expect(excerpt).toHaveLength(80);
    expect(excerpt[0]).toBe("line 21");
    expect(excerpt.at(-1)).toBe("line 100");
  });

  it("is cut at the front to 6000 characters", () => {
    const excerpt = logExcerpt(`${"x".repeat(9000)}\nend`, redact);
    expect(excerpt).toHaveLength(6000);
    expect(excerpt.endsWith("x\nend")).toBe(true);
  });

  it("masks token-like text before it is cut", () => {
    // The token straddles the cut: cut first, its tail would be too short for any pattern.
    const end = `\n${"y".repeat(5990)}`;
    const excerpt = logExcerpt(`echo ${TOKENS.github}${end}`, redact);
    expect(excerpt).not.toContain("a1B2a1B2");
    expect(logExcerpt(`token: ${TOKENS.sonar}\n##[error]x`, redact)).toBe("token: [redacted]\n##[error]x");
  });
});

describe("jobOf", () => {
  it.each([
    [JOB_URL, "42"],
    ["https://sonarcloud.io/dashboard?id=acme_shop&pullRequest=1", undefined],
    ["https://github.com/acme/shop/actions/runs/7", undefined],
    [undefined, undefined],
  ])("finds the job in %s", (url, job) => {
    expect(jobOf(url)).toBe(job);
  });
});

interface Fakes {
  logs?: Record<string, string>;
  gate?: QualityGate;
  issues?: SonarIssue[];
  analysis?: () => Promise<void>;
}

function fakeDeps({ logs = {}, gate = { status: "passed", conditions: [] }, issues = [], analysis }: Fakes = {}): FailureDeps & { lines: string[]; asked: unknown[] } {
  const lines: string[] = [];
  const asked: unknown[] = [];
  const fail = (): Promise<never> => Promise.reject(new Error("not used"));
  return {
    lines,
    asked,
    log: (line) => lines.push(line),
    pulls: {
      create: fail,
      readChecks: fail,
      squashMerge: fail,
      comment: fail,
      addLabels: fail,
      requestReviewers: fail,
      jobLog: (job) => {
        const log = logs[job];
        return log === undefined ? Promise.reject(new Error(`gh: Not Found (HTTP 404) ${TOKENS.github}`)) : Promise.resolve(log);
      },
    },
    sonar: {
      waitForAnalysis: async (target, commit, timeoutMs) => {
        asked.push({ target, commit, timeoutMs });
        await analysis?.();
        return { commit, date: "2026-12-18T20:00:00+0000" };
      },
      qualityGate: () => Promise.resolve(gate),
      newIssues: () => Promise.resolve(issues),
      issueStates: () => Promise.resolve(new Map()),
      newHotspots: () => Promise.resolve([]),
    },
  };
}

const failedRun = (url = JOB_URL): PullRequestChecks["checks"][number] => ({ name: "test", state: "failed", url });
const RED_GATE: QualityGate = { status: "failed", conditions: [FAILED, { ...FAILED, metric: "new_bugs", passed: true }] };

describe("collectFailure", () => {
  it("describes red CI with a failed quality gate", async () => {
    const deps = fakeDeps({ logs: { "42": "2026-12-18T20:00:00.0Z ##[error]boom\n" }, gate: RED_GATE, issues: [ISSUE] });
    const checks = [failedRun(), { name: "lint", state: "passed" as const }];
    expect(await collectFailure(deps, 3, HEAD, checks)).toEqual({
      checks: [{ name: "test", url: JOB_URL, log: "##[error]boom" }],
      conditions: [FAILED],
      issues: [ISSUE],
    });
    expect(deps.asked).toEqual([{ target: { pullRequest: 3 }, commit: HEAD, timeoutMs: 120_000 }]);
  });

  it("has a check without a job, and without its log", async () => {
    const deps = fakeDeps();
    const sonar = { name: "SonarCloud", state: "failed" as const, url: "https://sonarcloud.io/x" };
    expect(await collectFailure(deps, 3, HEAD, [sonar, { name: "status", state: "failed" }])).toEqual({
      checks: [{ name: "SonarCloud", url: "https://sonarcloud.io/x" }, { name: "status" }],
      conditions: [],
      issues: [],
    });
    expect(deps.lines).toEqual([]);
  });

  it("logs a log that cannot be read, redacted, and keeps the check", async () => {
    const deps = fakeDeps();
    expect(await collectFailure(deps, 3, HEAD, [failedRun()])).toMatchObject({ checks: [{ name: "test", url: JOB_URL }] });
    expect(deps.lines).toEqual(["could not read the log of test: gh: Not Found (HTTP 404) [redacted]"]);
  });

  it("uses the redactor of the run", async () => {
    const deps = { ...fakeDeps({ logs: { "42": "the secret is hunter2hunter2" } }), redact: createRedactor(["hunter2hunter2"]) };
    expect(await collectFailure(deps, 3, HEAD, [failedRun()])).toMatchObject({ checks: [{ log: "the secret is [redacted]" }] });
  });

  it("describes a failed quality gate when CI is green", async () => {
    const deps = fakeDeps({ gate: RED_GATE });
    expect(await collectFailure(deps, 3, HEAD, [{ name: "test", state: "passed" }])).toEqual({ checks: [], conditions: [FAILED], issues: [] });
  });

  it("keeps the failed checks when SonarQube times out", async () => {
    const analysis = (): Promise<void> => Promise.reject(new SonarError("timeout", "SonarQube did not analyse it in time"));
    const deps = fakeDeps({ logs: { "42": "boom" }, gate: RED_GATE, analysis });
    expect(await collectFailure(deps, 3, HEAD, [failedRun()])).toEqual({ checks: [{ name: "test", url: JOB_URL, log: "boom" }], conditions: [], issues: [] });
    expect(deps.lines).toEqual(["could not read the quality gate of pull request #3: SonarQube did not analyse it in time"]);
  });

  it("keeps the failed conditions when the issues cannot be read", async () => {
    const deps = fakeDeps({ gate: RED_GATE });
    deps.sonar.newIssues = () => Promise.reject(new Error("rate limited"));
    expect(await collectFailure(deps, 3, HEAD, [])).toEqual({ checks: [], conditions: [FAILED], issues: [] });
    expect(deps.lines).toEqual(["could not read the new issues of pull request #3: rate limited"]);
  });

  it("is undefined when it found nothing", async () => {
    const deps = fakeDeps({ issues: [ISSUE] });
    expect(await collectFailure(deps, 3, HEAD, [{ name: "test", state: "passed" }, { name: "slow", state: "pending" }])).toBeUndefined();
  });
});
