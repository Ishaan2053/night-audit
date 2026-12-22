import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PullRequests } from "../../src/git/github.ts";
import { openLedger, type Ledger } from "../../src/ledger/ledger.ts";
import { FakeGh } from "./fake-gh.ts";

const branch = "nightaudit/abc-fixer";
const step = "abc:gatekeeper";
const spec = { branch, base: "main", title: "-- Kill 1 mutant", body: "Body; $(rm -rf /)" };

let dir: string;
let ledger: Ledger;
let gh: FakeGh;
let pulls: PullRequests;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "nightaudit-github-"));
  gh = new FakeGh();
  open();
});
afterEach(() => {
  ledger.close();
  rmSync(dir, { recursive: true, force: true });
});

function open(): void {
  ledger = openLedger(join(dir, "ledger.jsonl"));
  pulls = new PullRequests(gh.run, "acme/shop", ledger);
}

function restart(): void {
  ledger.close();
  open();
}

describe("findByBranch", () => {
  it("prefers the open pull request, then the newest, and ignores forks", async () => {
    expect(await pulls.findByBranch(branch)).toBeUndefined();
    gh.add({ isCrossRepository: true });
    expect(await pulls.findByBranch(branch)).toBeUndefined();
    const open = gh.add();
    gh.add({ state: "CLOSED" });
    const newest = gh.add({ state: "CLOSED" });
    expect(await pulls.findByBranch(branch)).toEqual({
      number: open.number,
      url: open.url,
      state: "OPEN",
      branch,
      headSha: open.headRefOid,
    });
    open.state = "CLOSED";
    expect((await pulls.findByBranch(branch))?.number).toBe(newest.number);
  });
});

describe("create", () => {
  it("opens one pull request per step, also after a restart", async () => {
    const created = await pulls.create(step, spec);
    expect(created).toEqual({ number: 1, url: "https://github.com/acme/shop/pull/1" });
    expect(gh.calls[0]).toEqual(
      ["pr", "create", "--head", branch, "--base", "main", "--title", spec.title, "--body", spec.body].concat([
        "--repo",
        "acme/shop",
      ]),
    );
    restart();
    expect(await pulls.create(step, spec)).toEqual(created);
    expect(gh.count("create")).toBe(1);
  });

  it("finds the pull request when the reply was lost", async () => {
    gh.loseReplyTo = "create";
    await expect(pulls.create(step, spec)).rejects.toThrow("connection lost");
    restart();
    expect(await pulls.create(step, spec)).toMatchObject({ number: 1 });
    expect(gh.count("create")).toBe(1);
  });

  it("tries again when nothing was created", async () => {
    const failing = new PullRequests(() => Promise.resolve(""), "acme/shop", ledger);
    await expect(failing.create(step, spec)).rejects.toThrow("did not print a pull request URL");
    expect(await pulls.create(step, spec)).toMatchObject({ number: 1 });
  });
});

describe("readChecks", () => {
  const run = (status: string, conclusion: string) => ({ name: "check", status, conclusion });
  const passed = run("COMPLETED", "SUCCESS");

  it.each([
    ["none", null],
    ["none", []],
    ["passed", [passed, { context: "ci", state: "SUCCESS" }]],
    ["passed", [passed, run("COMPLETED", "SKIPPED"), run("COMPLETED", "NEUTRAL")]],
    ["no-run", [run("COMPLETED", "SKIPPED"), run("COMPLETED", "SKIPPED")]],
    ["no-run", [run("COMPLETED", "NEUTRAL")]],
    ["failed", [run("COMPLETED", "SKIPPED"), run("COMPLETED", "FAILURE")]],
    ["pending", [run("COMPLETED", "SKIPPED"), run("IN_PROGRESS", "")]],
    ["pending", [passed, run("IN_PROGRESS", "")]],
    ["pending", [passed, { context: "ci", state: "PENDING" }]],
    ["failed", [run("QUEUED", ""), run("COMPLETED", "CANCELLED")]],
    ["failed", [passed, { context: "ci", state: "ERROR" }]],
    ["failed", [passed, {}]],
  ])("is %s for %j", async (state, statusCheckRollup) => {
    gh.add({ statusCheckRollup });
    expect(await pulls.readChecks(1)).toMatchObject({ headSha: "head1", state });
  });

  it("names each check", async () => {
    gh.add({ statusCheckRollup: [passed, run("COMPLETED", "SKIPPED"), { context: "ci", state: "FAILURE" }, {}] });
    expect((await pulls.readChecks(1)).checks).toEqual([
      { name: "check", state: "passed" },
      { name: "check", state: "skipped" },
      { name: "ci", state: "failed" },
      { name: "unknown", state: "failed" },
    ]);
  });

  it("has the URL of a check run and of a commit status", async () => {
    const details = "https://github.com/acme/shop/actions/runs/7/job/42";
    gh.add({ statusCheckRollup: [{ ...passed, detailsUrl: details }, { context: "ci", state: "FAILURE", targetUrl: "https://ci.example/1" }] });
    expect((await pulls.readChecks(1)).checks).toEqual([
      { name: "check", state: "passed", url: details },
      { name: "ci", state: "failed", url: "https://ci.example/1" },
    ]);
  });
});

describe("jobLog", () => {
  it("reads the log of a job through the REST API", async () => {
    gh.jobLogs.set("42", "log text");
    expect(await pulls.jobLog("42")).toBe("log text");
    expect(gh.calls).toEqual([["api", "repos/acme/shop/actions/jobs/42/logs"]]);
  });

  it("refuses what is not a job id", async () => {
    await expect(pulls.jobLog("42/../../x")).rejects.toThrow(RangeError);
    expect(gh.calls).toEqual([]);
  });
});

describe("squashMerge", () => {
  const merged = { number: 1, mergeCommit: "merge1" };

  it("squash-merges once", async () => {
    gh.add();
    expect(await pulls.squashMerge(step, 1, "head1")).toEqual(merged);
    expect(gh.calls[0]).toContain("--squash");
    restart();
    expect(await pulls.squashMerge(step, 1, "head1")).toEqual(merged);
    expect(gh.count("merge")).toBe(1);
  });

  it("recognises its merge when the reply was lost", async () => {
    gh.add();
    gh.loseReplyTo = "merge";
    await expect(pulls.squashMerge(step, 1, "head1")).rejects.toThrow("connection lost");
    restart();
    expect(await pulls.squashMerge(step, 1, "head1")).toEqual(merged);
    expect(gh.count("merge")).toBe(1);
  });

  it("does not merge a head that was not checked", async () => {
    const pull = gh.add();
    await expect(pulls.squashMerge(step, 1, "older")).rejects.toThrow("head commit changed");
    expect(pull.state).toBe("OPEN");
  });

  it("does not report a queued pull request as merged", async () => {
    gh.add();
    gh.queueMerges = true;
    await expect(pulls.squashMerge(step, 1, "head1")).rejects.toThrow("#1 was not merged right away");
  });
});

describe("addLabels", () => {
  const LABEL_PATH = "repos/acme/shop/issues/1/labels";

  it("adds each label that exists, once, also after a restart", async () => {
    const pull = gh.add();
    await pulls.addLabels(step, 1, ["night-audit", "needs review: yes"]);
    expect(gh.calls).toEqual([
      ["api", "repos/acme/shop/labels/night-audit"],
      ["api", "--method", "POST", LABEL_PATH, "--raw-field", "labels[]=night-audit"],
      ["api", "repos/acme/shop/labels/needs%20review%3A%20yes"],
      ["api", "--method", "POST", LABEL_PATH, "--raw-field", "labels[]=needs review: yes"],
    ]);
    expect(pull.labels).toEqual(["night-audit", "needs review: yes"]);
    expect(ledger.effectStatus(`${step}:labels`).state).toBe("done");
    restart();
    await pulls.addLabels(step, 1, ["night-audit", "needs review: yes"]);
    expect(gh.calls).toHaveLength(4);
  });

  it("creates no label, and adds the others when one is wrong", async () => {
    const pull = gh.add();
    await expect(pulls.addLabels(step, 1, ["tpyo", "night-audit"])).rejects.toThrow(/^tpyo: gh: Not Found \(HTTP 404\)$/);
    expect(pull.labels).toEqual(["night-audit"]);
    expect(gh.repoLabels.has("tpyo")).toBe(false);
    // Not finished, so the next try runs again.
    gh.repoLabels.add("tpyo");
    restart();
    await pulls.addLabels(step, 1, ["tpyo", "night-audit"]);
    expect(pull.labels).toEqual(["night-audit", "tpyo"]);
  });

  it("calls and records nothing without labels", async () => {
    await pulls.addLabels(step, 1, []);
    expect(gh.calls).toEqual([]);
    expect(ledger.entries()).toEqual([]);
  });
});

describe("requestReviewers", () => {
  const REVIEWER_PATH = "repos/acme/shop/pulls/1/requested_reviewers";

  it("asks people and teams once, also after a restart", async () => {
    const pull = gh.add();
    await pulls.requestReviewers(step, 1, ["mona", "Acme/core"]);
    expect(gh.calls).toEqual([
      ["api", "--method", "POST", REVIEWER_PATH, "--raw-field", "reviewers[]=mona"],
      ["api", "--method", "POST", REVIEWER_PATH, "--raw-field", "team_reviewers[]=core"],
    ]);
    expect(pull.reviewers).toEqual(["mona", "team:core"]);
    expect(ledger.effectStatus(`${step}:reviewers`).state).toBe("done");
    restart();
    await pulls.requestReviewers(step, 1, ["mona", "Acme/core"]);
    expect(gh.calls).toHaveLength(2);
  });

  it("names every reviewer that failed, and asks the others", async () => {
    const pull = gh.add();
    await expect(pulls.requestReviewers(step, 1, ["author", "other/core", "mona"])).rejects.toThrow(
      /^author: gh: Reviews may only .*; other\/core: not a team of acme, which owns the repository$/,
    );
    expect(pull.reviewers).toEqual(["mona"]);
  });

  it("calls and records nothing without reviewers", async () => {
    await pulls.requestReviewers(step, 1, []);
    expect(gh.calls).toEqual([]);
    expect(ledger.entries()).toEqual([]);
  });
});

describe("comment", () => {
  it("posts each named comment once, even when the reply was lost", async () => {
    const pull = gh.add();
    gh.loseReplyTo = "comment";
    await expect(pulls.comment(step, "parked", 1, "Parked")).rejects.toThrow("connection lost");
    restart();
    const { url } = await pulls.comment(step, "parked", 1, "Parked");
    expect(url).toBe(`${pull.url}#issuecomment-1`);
    expect(await pulls.comment(step, "gate", 1, "Gate failed")).toEqual({ url: `${pull.url}#issuecomment-2` });
    expect(pull.comments.map(({ body }) => body.split("\n")[0])).toEqual(["Parked", "Gate failed"]);
  });

  it("posts again when the first attempt never arrived", async () => {
    await expect(pulls.comment(step, "parked", 1, "Parked")).rejects.toThrow("no such pull request");
    const pull = gh.add();
    await pulls.comment(step, "parked", 1, "Parked");
    expect(pull.comments).toHaveLength(1);
  });
});
