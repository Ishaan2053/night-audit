import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { issueStateOf, KEYS_PER_REQUEST, SonarClient } from "../../src/sonar/client.ts";
import { hotspotUrl, issueUrl } from "../../src/sonar/links.ts";
import { FakeClock } from "../replay/fork.ts";
import { closedIssue, FakeSonar, PROJECT, rawHotspot, rawIssue, TOKEN } from "./fake-sonar.ts";

let sonar: FakeSonar;
beforeEach(async () => {
  sonar = new FakeSonar();
  await sonar.start();
});
afterEach(() => sonar.stop());

function client(): SonarClient {
  return new SonarClient({ projectKey: PROJECT, token: TOKEN, clock: new FakeClock(), baseUrl: sonar.url });
}

describe("issueStates", () => {
  it("says closed, still open and unknown", async () => {
    sonar.known = [closedIssue("FIXED1"), rawIssue("OPEN1", 4, { status: "OPEN", issueStatus: "OPEN" })];
    const states = await client().issueStates(["FIXED1", "OPEN1", "GONE1"]);
    expect([...states]).toEqual([["FIXED1", "closed"], ["OPEN1", "open"], ["GONE1", "unknown"]]);
    const query = Object.fromEntries(sonar.requests.at(-1)?.searchParams ?? []);
    expect(query).toEqual({ issues: "FIXED1,OPEN1,GONE1", ps: "500" });
    expect(query).not.toHaveProperty("statuses");
  });

  it("asks nothing without keys", async () => {
    expect((await client().issueStates([])).size).toBe(0);
    expect(sonar.requests).toEqual([]);
  });

  it("sends at most 500 keys per request", async () => {
    const keys = Array.from({ length: KEYS_PER_REQUEST * 2 + 1 }, (_, index) => `K${String(index)}`);
    sonar.known = [closedIssue("K0"), closedIssue(`K${String(KEYS_PER_REQUEST * 2)}`)];
    const states = await client().issueStates([...keys, "K0"]);
    const sent = sonar.requests.map((url) => (url.searchParams.get("issues") ?? "").split(",").length);
    expect(sent).toEqual([500, 500, 1]);
    expect(states.size).toBe(keys.length);
    expect([states.get("K0"), states.get("K1000"), states.get("K1")]).toEqual(["closed", "closed", "unknown"]);
  });

  it("reads issueStatus first, then the older resolution", () => {
    expect(issueStateOf({ issueStatus: "CONFIRMED", status: "CLOSED" })).toBe("open");
    expect(issueStateOf({ issueStatus: "ACCEPTED" })).toBe("unknown");
    expect(issueStateOf({ issueStatus: "FALSE_POSITIVE", resolution: "FALSE-POSITIVE" })).toBe("unknown");
    expect(issueStateOf({ status: "CLOSED", resolution: "REMOVED" })).toBe("closed");
    expect(issueStateOf({ status: "REOPENED" })).toBe("open");
    expect(issueStateOf({ status: "RESOLVED", resolution: "WONTFIX" })).toBe("unknown");
  });
});

describe("newHotspots", () => {
  const touched = [{ path: "src/price.ts", ranges: [{ start: 3, end: 5 }] }];

  it("keeps the hotspots on touched lines of new code on main", async () => {
    sonar.hotspots = [rawHotspot("H1", 4), rawHotspot("H2", 9), rawHotspot("H3", 4, { component: `${PROJECT}:src/other.ts` })];
    const hotspots = await client().newHotspots([...touched, { path: "src/other.ts", ranges: [] }]);
    expect(hotspots).toEqual([
      {
        key: "H1",
        rule: "typescript:S2068",
        message: "Make sure this hard-coded password is not used in production.",
        vulnerabilityProbability: "HIGH",
        securityCategory: "auth",
        path: "src/price.ts",
        lines: { start: 4, end: 4 },
        url: hotspotUrl(PROJECT, "H1"),
      },
    ]);
    const query = Object.fromEntries(sonar.requests.at(-1)?.searchParams ?? []);
    expect(query).toEqual({ projectKey: PROJECT, sinceLeakPeriod: "true", status: "TO_REVIEW", files: "src/price.ts", ps: "500", p: "1" });
  });

  it("reads every page and a hotspot with only a line", async () => {
    sonar.hotspots = Array.from({ length: 501 }, (_, index) => rawHotspot(`H${String(index)}`, index === 500 ? 5 : 100));
    sonar.hotspots[500] = { ...sonar.hotspots[500], textRange: undefined };
    const hotspots = await client().newHotspots(touched);
    expect(hotspots.map(({ key, lines }) => [key, lines])).toEqual([["H500", { start: 5, end: 5 }]]);
    expect(sonar.requests.map((url) => url.searchParams.get("p"))).toEqual(["1", "2"]);
  });

  it("asks nothing without a touched line", async () => {
    expect(await client().newHotspots([{ path: "src/price.ts", ranges: [] }])).toEqual([]);
    expect(sonar.requests).toEqual([]);
  });
});

describe("links", () => {
  it("point to SonarQube Cloud", () => {
    expect(issueUrl("a b", "K1")).toBe("https://sonarcloud.io/project/issues?id=a+b&open=K1");
    expect(hotspotUrl("p", "H1")).toBe("https://sonarcloud.io/security_hotspots?id=p&hotspots=H1");
  });
});
