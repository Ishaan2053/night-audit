import { mkdir, mkdtemp, readFile, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import {
  collectEvidence,
  failedCondition,
  parseBuildLog,
  projectKeyOf,
  renderEvidence,
  runEvidence,
} from "../../scripts/build-evidence.ts";
import type { Gh } from "../../src/git/github.ts";

const REPO = "acme/shop";
const KEY = "acme-secret-key";
const LOG = `# Build log

| Ticket | Title | Finished (UTC) | Tirion session | Tirion runs |
|---|---|---|---|---|
| T01 | Scaffold | 2026-12-16 21:17:20 | sess_aaa | 2 |
| T05 | Config | 2026-12-17 08:20:32 | sess_bbb | 1 |
| T07 | Git | 2026-12-17 08:40:09 | sess_ccc | 1 |
`;
const FAILED_SUMMARY =
  "Failed conditions  \n![](https://img/failed.svg '') [B Security Rating on New Code](https://sonarcloud.io/x?id=" +
  KEY +
  ") (required ≥ A)  \n  \n[See analysis details on SonarQube Cloud](https://sonarcloud.io/dashboard?id=" +
  KEY +
  ")";

interface Run {
  name: string;
  conclusion: string | null;
  completed_at?: string;
  summary?: string;
}

function run({ name, conclusion, completed_at = "2026-12-17T08:00:00Z", summary = "" }: Run): object {
  return {
    name,
    conclusion,
    completed_at,
    html_url: `https://github.com/${REPO}/runs/${String(name.length)}`,
    output: { title: null, summary },
  };
}

const pass = (name: string): Run => ({ name, conclusion: "success" });

const PULLS = [
  { number: 1, title: "T01: Scaffold", sha: ["a1"], session: "sess_aaa" },
  { number: 4, title: "T05: Config", sha: ["b1", "b2"], session: "sess_bbb" },
  { number: 6, title: "Bump the lock file", sha: ["c1"], session: undefined },
  { number: 7, title: "T07: Git", sha: ["d1"], session: "sess_zzz" },
];

const RUNS: Record<string, Run[]> = {
  a1: [pass("check")],
  b1: [pass("check"), { name: "SonarCloud Code Analysis", conclusion: "failure", summary: FAILED_SUMMARY }],
  b2: [pass("check"), pass("SonarCloud Code Analysis")],
  c1: [pass("check"), pass("SonarCloud Code Analysis")],
  d1: [
    pass("check"),
    { name: "SonarCloud Code Analysis", conclusion: "failure", completed_at: "2026-12-17T08:00:00Z" },
    { name: "SonarCloud Code Analysis", conclusion: "success", completed_at: "2026-12-17T09:00:00Z" },
  ],
};

let calls: string[][];
let root: string;

function fakeGh(fail?: string): Gh {
  return (args) => {
    calls.push([...args]);
    const joined = args.join(" ");
    if (fail !== undefined && joined.includes(fail)) return Promise.reject(new Error("gh: HTTP 502"));
    if (args[0] === "repo") return Promise.resolve(JSON.stringify({ nameWithOwner: REPO }));
    if (args[1] === "list") {
      return Promise.resolve(
        JSON.stringify(
          PULLS.map(({ number, title }) => ({
            number,
            title,
            state: number === 6 ? "CLOSED" : "MERGED",
            url: `https://github.com/${REPO}/pull/${String(number)}`,
            mergedAt: number === 6 ? null : "2026-12-17T08:26:00Z",
            additions: 10,
            deletions: 2,
          })),
        ),
      );
    }
    if (args[1] === "view") {
      const pull = PULLS.find(({ number }) => String(number) === args[2]);
      const commits = (pull?.sha ?? []).map((oid) => ({
        oid,
        messageBody: pull?.session === undefined ? "" : `Implemented by Tirion. Session: ${pull.session}`,
        authors: [{ name: "Jane Doe", email: "jane@example.com" }],
      }));
      return Promise.resolve(JSON.stringify({ commits }));
    }
    const sha = /commits\/(\w+)\/check-runs/.exec(joined)?.[1] ?? "";
    return Promise.resolve(JSON.stringify({ check_runs: (RUNS[sha] ?? []).map(run) }));
  };
}

function fakeFetch(status = "OK"): typeof fetch {
  return (input) => {
    calls.push(["fetch", input instanceof URL ? input.href : JSON.stringify(input)]);
    return Promise.resolve(Response.json({ projectStatus: { status } }));
  };
}

const NOW = (): Date => new Date("2026-12-18T14:00:00Z");

beforeEach(async () => {
  calls = [];
  root = await mkdtemp(join(tmpdir(), "evidence-"));
  await mkdir(join(root, "docs"));
  await writeFile(join(root, "docs", "BUILD_LOG.md"), LOG);
  await writeFile(join(root, "sonar-project.properties"), `sonar.organization=acme\nsonar.projectKey=${KEY}\n`);
});

async function page(): Promise<string> {
  return renderEvidence(await collectEvidence(fakeGh(), fakeFetch(), root, NOW));
}

describe("parseBuildLog", () => {
  it("reads the session and runs of each ticket", () => {
    expect(parseBuildLog(LOG).get("T01")).toEqual({ session: "sess_aaa", runs: 2 });
    expect(parseBuildLog(LOG).size).toBe(3);
  });
});

describe("failedCondition", () => {
  it("keeps the link text without URLs and images", () => {
    expect(failedCondition(FAILED_SUMMARY)).toBe("B Security Rating on New Code");
  });

  it("points to the pull request when the pattern does not match", () => {
    expect(failedCondition("Something else")).toBe("see the pull request");
    expect(failedCondition("Failed conditions with no link")).toBe("see the pull request");
    expect(failedCondition(null)).toBe("see the pull request");
  });
});

describe("projectKeyOf", () => {
  it("reads the key", () => {
    expect(projectKeyOf(`a=b\nsonar.projectKey=${KEY}\n`)).toBe(KEY);
    expect(projectKeyOf("a=b")).toBeUndefined();
  });
});

describe("collectEvidence and renderEvidence", () => {
  it("makes one call at a time, in order, and reads the gate of main without a token", async () => {
    await page();
    expect(calls[0]).toEqual(["repo", "view", "--json", "nameWithOwner"]);
    expect(calls[1]?.slice(0, 7)).toEqual(["pr", "list", "--state", "all", "--limit", "300", "--json"]);
    expect(calls[1]?.[7]).not.toContain("commits");
    expect(calls[2]?.slice(0, 5)).toEqual(["pr", "view", "1", "--json", "commits"]);
    expect(calls[3]?.join(" ")).toContain(`repos/${REPO}/commits/a1/check-runs`);
    expect(calls.at(-1)?.[1]).toBe(
      `https://sonarcloud.io/api/qualitygates/project_status?projectKey=${KEY}&branch=main`,
    );
  });

  it("shows a normal pull request", async () => {
    expect(await page()).toContain(
      `| T05 | \`sess_bbb\` | 1 | [#4](https://github.com/${REPO}/pull/4) | [passed](https://github.com/${REPO}/runs/5) |`,
    );
  });

  it("lists a commit the gate stopped, its condition and the repairing commit", async () => {
    const text = await page();
    expect(text).toContain("## Stopped by the quality gate");
    expect(text).toContain(
      `| T05 | [\`b1\`](https://github.com/${REPO}/commit/b1) | B Security Rating on New Code | [\`b2\`](https://github.com/${REPO}/commit/b2) |`,
    );
    expect(text).toContain("passed](https://github.com/acme/shop/runs/24) after 1 stop |");
  });

  it("uses the latest run of a repeated check", async () => {
    expect(await page()).not.toContain("commit/d1");
  });

  it("reads a missing gate as not set up yet, never as a pass", async () => {
    expect(await page()).toMatch(/\| T01 \| `sess_aaa` \| 2 \| \[#1\]\([^)]+\) \| \[passed\]\([^)]+\) \| not set up yet \|/);
  });

  it("lists pull requests without a ticket id separately", async () => {
    const text = await page();
    expect(text).not.toContain("| Bump");
    expect(text).toContain(`- [#6](https://github.com/${REPO}/pull/6) Bump the lock file: closed, +10 −2`);
  });

  it("shows both sessions when the log and the commit differ", async () => {
    expect(await page()).toContain("| T07 | log `sess_ccc`; commit `sess_zzz` |");
  });

  it("gives totals and the gate of main, and no e-mail, author or project key", async () => {
    const text = await page();
    expect(text).toContain("4 pull requests, 3 of them for a ticket, 3 merged; the quality gate stopped 1 commit");
    expect(text).toContain("Quality gate of `main` on SonarQube Cloud: **passed** (read 2026-12-18 14:00 UTC).");
    expect(text).not.toMatch(/[\w.+-]+@[\w-]+\.[\w.]+/);
    expect(text).not.toContain("Jane");
    expect(text).not.toContain(KEY);
    expect(text).not.toContain("sonarcloud.io");
  });

  it("goes on when the gate of main cannot be read", async () => {
    const broken: typeof fetch = () => Promise.reject(new Error("offline"));
    const text = renderEvidence(await collectEvidence(fakeGh(), broken, root, NOW));
    expect(text).toContain("**could not be read**");
    const failed = renderEvidence(await collectEvidence(fakeGh(), fakeFetch("ERROR"), root, NOW));
    expect(failed).toContain("**failed**");
  });

  it("stops when the list may be cut", async () => {
    const full: Gh = (args) =>
      args[1] === "list"
        ? Promise.resolve(JSON.stringify(Array.from({ length: 300 }, (_, number) => ({ number }))))
        : fakeGh()(args);
    await expect(collectEvidence(full, fakeFetch(), root, NOW)).rejects.toThrow(/may be cut/);
  });
});

describe("runEvidence", () => {
  it("writes the page", async () => {
    const lines: string[] = [];
    expect(await runEvidence({ gh: fakeGh(), fetch: fakeFetch(), root, now: NOW, log: (line) => lines.push(line) })).toBe(0);
    expect(await readFile(join(root, "docs", "EVIDENCE.md"), "utf8")).toContain("| T05 |");
    expect(lines).toEqual(["wrote docs/EVIDENCE.md: 4 pull requests"]);
  });

  it("ends with 1 on a gh error and leaves the old file unchanged", async () => {
    await writeFile(join(root, "docs", "EVIDENCE.md"), "old");
    const lines: string[] = [];
    const code = await runEvidence({ gh: fakeGh("check-runs"), fetch: fakeFetch(), root, log: (line) => lines.push(line) });
    expect(code).toBe(1);
    expect(lines).toEqual(["evidence: gh: HTTP 502"]);
    expect(await readFile(join(root, "docs", "EVIDENCE.md"), "utf8")).toBe("old");
    expect(await readdir(join(root, "docs"))).toEqual(["BUILD_LOG.md", "EVIDENCE.md"]);
  });
});
