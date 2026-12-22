import { describe, expect, it } from "vitest";
import { buildReport, type NightReport, type ReportedPull, type SuspectedBug } from "../../src/report/build.ts";
import { QUIET } from "../../src/report/content.ts";
import { headline } from "../../src/report/headline.ts";
import { busyNight, mutant, NIGHT, pull } from "./night-ledger.ts";

const EMPTY = buildReport([], NIGHT);

function commits(amount: number): NightReport["commits"] {
  return Array.from({ length: amount }, (_, index) => ({ sha: String(index).repeat(7), subject: "s", author: "human", survivors: 0 }));
}

function pulls(amount: number, state: ReportedPull["state"]): ReportedPull[] {
  return Array.from({ length: amount }, (_, index) => ({ ...pull(index + 1), sha: "1111111", source: "mutator", state, reason: "r" }));
}

function bugs(amount: number): SuspectedBug[] {
  return Array.from({ length: amount }, (_, index) => ({ sha: "2222222", file: "t.ts", name: `n${String(index)}`, output: "" }));
}

function parked(amount: number): NightReport["parked"] {
  return Array.from({ length: amount }, (_, index) => ({ sha: String(index + 3).repeat(7), stage: "intake", reason: "x" }));
}

function survivors(amount: number): NightReport["survivors"] {
  return Array.from({ length: amount }, (_, index) => ({ ...mutant(index + 1), commit: "1111111" }));
}

function night(fields: Partial<NightReport>, killedByNewTests = 0): NightReport {
  return { ...EMPTY, commits: commits(18), ...fields, mutants: { ...EMPTY.mutants, killedByNewTests } };
}

describe("headline", () => {
  it("is the quiet text on a quiet night", () => {
    expect(headline(EMPTY)).toBe(QUIET);
  });

  it.each([
    [{ bugs: bugs(1), pulls: pulls(7, "merged") }, "1 suspected bug needs you. 18 commits audited, 7 test pull requests merged."],
    [{ bugs: bugs(2), commits: commits(1) }, "2 suspected bugs need you. 1 commit audited, nothing merged."],
    [{ bugs: bugs(1), pulls: pulls(1, "merged"), commits: commits(1) }, "1 suspected bug needs you. 1 commit audited, 1 test pull request merged."],
    [
      { bugs: bugs(1), pulls: [...pulls(1, "waiting"), ...pulls(7, "merged")], parked: parked(1) },
      "1 suspected bug and 2 more items need you. 18 commits audited, 7 test pull requests merged.",
    ],
    [{ bugs: bugs(1), parked: parked(1) }, "1 suspected bug and 1 more item need you. 18 commits audited, nothing merged."],
  ])("names the suspected bugs first: %#", (fields, text) => {
    expect(headline(night(fields))).toBe(text);
  });

  it.each([
    [{ pulls: pulls(2, "waiting"), parked: parked(1) }, "3 items need you: 2 pull requests, 1 parked commit."],
    [{ pulls: pulls(1, "waiting") }, "1 item needs you: 1 pull request."],
    [{ parked: parked(2) }, "2 items need you: 2 parked commits."],
  ])("counts waiting and parked items: %#", (fields, text) => {
    expect(headline(night(fields))).toBe(text);
  });

  it("names the pull requests merged when nothing needs a person", () => {
    expect(headline(night({ pulls: pulls(7, "merged"), survivors: survivors(2) }, 9))).toBe(
      "Nothing needs you. 18 commits audited, 7 test pull requests merged, 9 test gaps closed.",
    );
    expect(headline(night({ pulls: pulls(1, "merged"), commits: commits(1) }, 1))).toBe(
      "Nothing needs you. 1 commit audited, 1 test pull request merged, 1 test gap closed.",
    );
    expect(headline(night({ pulls: pulls(1, "merged") }))).toBe("Nothing needs you. 18 commits audited, 1 test pull request merged.");
  });

  it("calls only a SonarQube pull request a fix", () => {
    const fixes = (amount: number): ReportedPull[] => pulls(amount, "merged").map((each) => ({ ...each, source: "analyst" }));
    expect(headline(night({ pulls: fixes(1) }))).toBe("Nothing needs you. 18 commits audited, 1 fix merged.");
    expect(headline(night({ pulls: [...pulls(1, "merged"), ...fixes(2)] }))).toBe("Nothing needs you. 18 commits audited, 1 test pull request and 2 fixes merged.");
  });

  it("names the survivors that are left", () => {
    expect(headline(night({ survivors: survivors(4) }))).toBe("Nothing needs you, but 4 changes would go unnoticed by the tests.");
    expect(headline(night({ survivors: survivors(1) }))).toBe("Nothing needs you, but 1 change would go unnoticed by the tests.");
  });

  it("finds no gap only in what was audited", () => {
    expect(headline(night({}))).toBe("Nothing needs you. 18 commits audited and no gap found.");
    expect(headline(night({ commits: commits(1) }))).toBe("Nothing needs you. 1 commit audited and no gap found.");
    expect(headline(night({ untested: ["1111111"] }))).toBe("Nothing needs you. 18 commits audited.");
    expect(headline(night({ commits: [], queued: 1 }))).toBe("Nothing needs you. 1 commit is not finished yet.");
  });

  it("adds the commits that are not finished yet", () => {
    expect(headline(night({ queued: 2 }))).toBe("Nothing needs you. 18 commits audited and no gap found. 2 commits are not finished yet.");
    expect(headline(buildReport(busyNight(), NIGHT))).toBe(
      "1 suspected bug and 2 more items need you. 3 commits audited, 1 test pull request merged. 1 commit is not finished yet.",
    );
  });
});
