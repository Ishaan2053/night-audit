import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SonarClient, type SonarClientOptions } from "../../src/sonar/client.ts";
import { SonarError } from "../../src/sonar/errors.ts";
import { FakeClock } from "../replay/fork.ts";
import { FakeSonar, PROJECT, rawIssue, TOKEN } from "./fake-sonar.ts";

const MAIN = { branch: "main" };
const PULL = { pullRequest: 7 };
const SHA = "a".repeat(40);
const OLDER = "b".repeat(40);
const MINUTE = 60_000;

let sonar: FakeSonar;
let clock: FakeClock;
beforeEach(async () => {
  sonar = new FakeSonar();
  clock = new FakeClock();
  await sonar.start();
});
afterEach(() => sonar.stop());

function client(options: Partial<SonarClientOptions> = {}): SonarClient {
  return new SonarClient({ projectKey: PROJECT, token: TOKEN, clock, baseUrl: sonar.url, ...options });
}

async function failure(work: Promise<unknown>): Promise<SonarError> {
  const error = await work.then(
    () => undefined,
    (reason: unknown) => reason,
  );
  if (!(error instanceof SonarError)) throw new Error(`expected a SonarError, got ${String(error)}`);
  return error;
}

describe("newIssues", () => {
  it("asks for the new code of a branch", async () => {
    sonar.main = [SHA];
    sonar.issues = [rawIssue("I1", 4)];
    expect(await client().newIssues(MAIN)).toMatchObject([{ key: "I1", path: "src/price.ts" }]);
    const query = Object.fromEntries(sonar.requests.at(-1)?.searchParams ?? []);
    expect(query).toMatchObject({ branch: "main", sinceLeakPeriod: "true", resolved: "false" });
  });

  it("asks for the issues of a pull request", async () => {
    sonar.pulls.set(7, SHA);
    expect(await client().newIssues(PULL)).toEqual([]);
    const query = sonar.requests.at(-1)?.searchParams;
    expect(query?.get("pullRequest")).toBe("7");
    expect(query?.has("sinceLeakPeriod")).toBe(false);
  });

  it("keeps only issues on touched lines, from every page", async () => {
    sonar.main = [SHA];
    sonar.issues = Array.from({ length: 1001 }, (_, index) => rawIssue(`I${String(index + 1)}`, index + 1));
    const touched = [{ path: "src/price.ts", ranges: [{ start: 1, end: 1 }, { start: 1001, end: 1200 }] }];
    const issues = await client().newIssues(MAIN, touched);
    expect(issues.map(({ key }) => key)).toEqual(["I1", "I1001"]);
  });

  it("does not report a target without an analysis as clean", async () => {
    expect(await failure(client().newIssues(PULL))).toMatchObject({
      kind: "not-analysed",
      message: "SonarQube has no analysis of pull request #7",
    });
    expect((await failure(client().newIssues(MAIN))).message).toContain("branch main");
    expect((await failure(client({ projectKey: "typo" }).newIssues(MAIN))).kind).toBe("not-found");
  });

  it.each([
    ["too-many-issues", { paging: { total: 10_001 }, issues: [] }],
    ["invalid-response", { paging: { total: 3 }, issues: [] }],
    ["invalid-response", { issues: [] }],
    ["invalid-response", { paging: { total: 0 } }],
  ])("fails with %s instead of returning part of the list", async (kind, reply) => {
    sonar.main = [SHA];
    sonar.replies.set("issues/search", reply);
    expect((await failure(client().newIssues(MAIN))).kind).toBe(kind);
  });
});

describe("qualityGate", () => {
  it.each([
    ["OK", "passed"],
    ["ERROR", "failed"],
    ["NONE", "none"],
    ["SOMETHING_NEW", "failed"],
  ])("maps %s to %s", async (status, expected) => {
    sonar.gate = { status, conditions: [] };
    expect(await client().qualityGate(MAIN)).toEqual({ status: expected, conditions: [] });
  });

  it("returns the conditions of a pull request", async () => {
    sonar.pulls.set(7, SHA);
    const coverage = { metricKey: "new_coverage", comparator: "LT", errorThreshold: "80", actualValue: "61.5" };
    sonar.gate = { status: "ERROR", conditions: [{ status: "ERROR", ...coverage }] };
    expect((await client().qualityGate(PULL)).conditions).toEqual([
      { metric: "new_coverage", passed: false, actual: "61.5", threshold: "80" },
    ]);
  });

  it("fails when there is no answer about the gate", async () => {
    expect(await failure(client().qualityGate(PULL))).toMatchObject({
      kind: "not-found",
      message: "qualitygates/project_status: not found (HTTP 404): Component not found",
    });
    sonar.gate = {};
    expect((await failure(client().qualityGate(MAIN))).kind).toBe("invalid-response");
  });
});

describe("errors", () => {
  it.each([
    [401, "unauthorized", "rejected SONAR_TOKEN"],
    [403, "forbidden", "needs 'Browse'"],
    [400, "rejected", "refused the request"],
  ])("maps %i to %s without trying again", async (status, kind, text) => {
    sonar.failures.push({ status });
    const error = await failure(client().qualityGate(MAIN));
    expect(error.kind).toBe(kind);
    expect(error.message).toContain(text);
    expect(sonar.requests).toHaveLength(1);
  });

  it("waits after a 429, at least as long as the server asks", async () => {
    const date = new Date(clock.now().getTime() + 15_000 + 90_000).toUTCString();
    sonar.failures.push(
      { status: 429 },
      { status: 429, headers: { "Retry-After": date } },
      { status: 429, headers: { "Retry-After": "100" } },
      { status: 429, headers: { "Retry-After": "86400" } },
    );
    expect((await client().qualityGate(MAIN)).status).toBe("passed");
    expect(clock.sleeps).toEqual([15_000, 90_000, 100_000, 300_000]);
  });

  it("gives up when the rate limit stays", async () => {
    const limited = { status: 429, headers: { "Retry-After": "soon" } };
    sonar.failures.push(limited, limited, limited, limited, limited);
    expect((await failure(client().qualityGate(MAIN))).kind).toBe("rate-limited");
    expect(clock.sleeps).toEqual([15_000, 30_000, 60_000, 120_000]);
  });

  it("tries again after server errors, lost connections and timeouts", async () => {
    sonar.failures.push({ status: 503, body: "<html>" }, "drop", "hang");
    expect((await client({ requestTimeoutMs: 200 }).qualityGate(MAIN)).status).toBe("passed");
    expect(sonar.requests).toHaveLength(4);
  });

  it("rejects a reply that is not JSON", async () => {
    sonar.failures.push({ status: 200, body: "<html>" });
    expect((await failure(client().qualityGate(MAIN))).kind).toBe("invalid-response");
  });

  it("reports a missing or malformed token without repeating it", () => {
    expect(() => client({ token: undefined })).toThrow("SONAR_TOKEN is not set");
    expect(() => client({ token: "secret\nvalue" })).toThrow(/^SONAR_TOKEN contains characters that no token has$/);
  });
});

describe("waitForAnalysis", () => {
  it("polls with growing delays until the commit is analysed", async () => {
    sonar.pulls.set(7, OLDER);
    clock.onSleep = () => {
      if (clock.sleeps.length === 6) sonar.pulls.set(7, SHA);
    };
    const analysis = await client().waitForAnalysis(PULL, SHA, 10 * MINUTE);
    expect(analysis).toEqual({ commit: SHA, date: "2026-12-18T20:00:00+0000" });
    expect(clock.sleeps).toEqual([5000, 10_000, 20_000, 40_000, 60_000, 60_000]);
  });

  it("finds a commit of main that is not the latest", async () => {
    sonar.main = [SHA, OLDER];
    expect((await client().waitForAnalysis(MAIN, OLDER, MINUTE)).commit).toBe(OLDER);
    expect(clock.sleeps).toEqual([]);
  });

  it("checks once more at the deadline, then says what was analysed", async () => {
    sonar.main = [OLDER];
    const error = await failure(client().waitForAnalysis(MAIN, SHA, 20_000));
    expect(error.kind).toBe("timeout");
    expect(error.message).toBe(
      `SonarQube did not analyse ${SHA} on branch main within 1 minute: the latest analysis is of ${OLDER}`,
    );
    expect(clock.sleeps).toEqual([5000, 10_000, 5000]);
  });

  it("keeps polling through rate limits and lost connections", async () => {
    sonar.main = [SHA];
    sonar.failures.push({ status: 429, headers: { "Retry-After": "30" } }, "drop");
    expect((await client().waitForAnalysis(MAIN, SHA, 2 * MINUTE)).commit).toBe(SHA);
    expect(clock.sleeps).toEqual([30_000, 10_000]);
  });

  it("names the last problem when the time is up", async () => {
    sonar.failures.push({ status: 429 });
    const error = await failure(client().waitForAnalysis(MAIN, SHA, 0));
    expect(error).toMatchObject({ kind: "timeout", cause: { kind: "rate-limited" } });
    expect(error.message).toContain("rate limit");
  });

  it("stops at once when waiting cannot help", async () => {
    sonar.failures.push({ status: 403 });
    expect((await failure(client().waitForAnalysis(MAIN, SHA, MINUTE))).kind).toBe("forbidden");
    await expect(client().waitForAnalysis(MAIN, "abc1234", MINUTE)).rejects.toThrow("not a full commit SHA");
    expect(clock.sleeps).toEqual([]);
  });
});
