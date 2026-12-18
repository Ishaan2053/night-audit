import { describe, expect, it } from "vitest";
import type { PullRequestChecks } from "../../src/git/github.ts";
import { missingChecks, relevantChecks } from "../../src/pipeline/required-checks.ts";

type Check = PullRequestChecks["checks"][number];

const HEAD = "abc1234";
const test = (state: Check["state"]): Check => ({ name: "test", state, url: "https://example.test/test" });
const lint = (state: Check["state"]): Check => ({ name: "lint", state });

function checksOf(checks: Check[], state: PullRequestChecks["state"]): PullRequestChecks {
  return { headSha: HEAD, state, checks };
}

describe("relevantChecks", () => {
  it.each<[string, PullRequestChecks, string[], PullRequestChecks]>([
    ["an empty list", checksOf([test("passed"), lint("failed")], "failed"), [], checksOf([test("passed"), lint("failed")], "failed")],
    ["a foreign check that failed", checksOf([test("passed"), lint("failed")], "failed"), ["test"], checksOf([test("passed")], "passed")],
    ["a required check that failed", checksOf([test("failed"), lint("passed")], "failed"), ["test"], checksOf([test("failed")], "failed")],
    [
      "a required check that is missing",
      checksOf([test("passed"), lint("failed")], "failed"),
      ["test", "build"],
      checksOf([test("passed"), { name: "build", state: "pending" }], "pending"),
    ],
    [
      "two entries of one name, one failed",
      checksOf([test("passed"), lint("passed"), test("failed")], "failed"),
      ["test"],
      checksOf([test("passed"), test("failed")], "failed"),
    ],
    ["a required check that was skipped", checksOf([test("skipped"), lint("passed")], "passed"), ["test"], checksOf([test("skipped")], "no-run")],
    [
      "a required check that was skipped beside one that passed",
      checksOf([test("skipped"), lint("passed")], "passed"),
      ["test", "lint"],
      checksOf([test("skipped"), lint("passed")], "passed"),
    ],
    ["no checks at all", checksOf([], "none"), ["test"], checksOf([{ name: "test", state: "pending" }], "pending")],
    ["no checks and an empty list", checksOf([], "none"), [], checksOf([], "none")],
    ["a name that differs in case", checksOf([{ name: "Test", state: "passed" }], "passed"), ["test"], checksOf([{ name: "test", state: "pending" }], "pending")],
  ])("handles %s", (_name, checks, required, expected) => {
    expect(relevantChecks(checks, required)).toEqual(expected);
  });

  it("returns the same object for an empty list", () => {
    const checks = checksOf([lint("failed")], "failed");
    expect(relevantChecks(checks, [])).toBe(checks);
  });

  it("keeps headSha", () => {
    expect(relevantChecks({ headSha: "other", state: "none", checks: [] }, ["test"]).headSha).toBe("other");
  });
});

describe("missingChecks", () => {
  it("names each required check that GitHub does not show, once", () => {
    expect(missingChecks(checksOf([test("failed")], "failed"), ["build", "test", "build"])).toEqual(["build"]);
  });
});
