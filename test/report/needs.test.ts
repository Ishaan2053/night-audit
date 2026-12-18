import { describe, expect, it } from "vitest";
import { buildReport, type NightReport, type ReportedPull } from "../../src/report/build.ts";
import { needsCount, needsYou, SLACK_UNCERTAIN } from "../../src/report/needs.ts";
import { busyNight, done, entry, NIGHT, pull } from "./night-ledger.ts";

const EMPTY = buildReport([], NIGHT);
const BUG = { sha: "2222222", file: "test/price.test.ts", name: "never goes below 0", output: "", pull: pull(3) };
const WAITING: ReportedPull = { ...pull(2), sha: "1111111", source: "analyst", state: "waiting", reason: "the commit is parked" };

function night(fields: Partial<NightReport>): NightReport {
  return { ...EMPTY, ...fields };
}

describe("needsYou", () => {
  it("shows a commit parked only for a suspected bug as the bug", () => {
    const needs = needsYou(buildReport(busyNight(), NIGHT));
    expect(needs.bugs).toMatchObject([{ sha: "2222222" }]);
    expect(needs.pulls).toMatchObject([{ pull: { number: 2 } }]);
    expect(needs.pulls[0]).not.toHaveProperty("parked");
    expect(needs.parked).toMatchObject([{ sha: "3333333", stage: "intake" }]);
    expect(needsCount(needs)).toBe(3);
  });

  it("shows a commit parked for a waiting pull request as that pull request, with the reason", () => {
    const parked = [{ sha: "1111111", stage: "gatekeeper", reason: `${WAITING.url}: CI failed: test` }];
    const needs = needsYou(night({ pulls: [WAITING], parked }));
    expect(needs.pulls).toEqual([{ pull: WAITING, parked: "CI failed: test" }]);
    expect(needs.parked).toEqual([]);
  });

  it("keeps a parked item for another problem next to a suspected bug", () => {
    const reason = `${BUG.pull.url}: suspected bug; b-analyst: push failed; ${pull(9).url}: closed`;
    const needs = needsYou(night({ bugs: [BUG], parked: [{ sha: "2222222", stage: "gatekeeper", reason }] }));
    expect(needs.bugs).toEqual([BUG]);
    expect(needs.parked).toEqual([{ sha: "2222222", stage: "gatekeeper", reason: `b-analyst: push failed; ${pull(9).url}: closed` }]);
  });

  it("has one line when the Slack message may not have been posted", () => {
    expect(needsYou(EMPTY).notes).toEqual([]);
    const needs = needsYou(night({ slackUncertain: true }));
    expect(needs.notes).toEqual([SLACK_UNCERTAIN]);
    expect(needsCount(needs)).toBe(1);
  });

  it("finds an open or uncertain Slack try of the night only", () => {
    const key = `night-${NIGHT}:reporter:slack-1`;
    const started = entry({ type: "effect", key, state: "started" });
    expect(buildReport([started], NIGHT).slackUncertain).toBe(true);
    expect(buildReport([started], "2026-01-01").slackUncertain).toBe(false);
    expect(buildReport([started, done(key, { posted: true })], NIGHT).slackUncertain).toBe(false);
    expect(buildReport([started, done(key, { posted: true, uncertain: true })], NIGHT).slackUncertain).toBe(true);
  });

  it("splits only the reasons of the Gatekeeper, and only for problems of the same commit", () => {
    const intake = { sha: "2222222", stage: "intake", reason: `${BUG.pull.url}: a; b` };
    const other = { sha: "5555555", stage: "gatekeeper", reason: `${WAITING.url}: CI failed` };
    const needs = needsYou(night({ bugs: [BUG], pulls: [WAITING], parked: [intake, other] }));
    expect(needs.parked).toEqual([intake, other]);
    expect(needs.pulls).toEqual([{ pull: WAITING }]);
  });
});
