import type { NightReport } from "./build.ts";
import { count, isQuiet, pullsIn, QUIET } from "./content.ts";
import { needsCount, needsYou, type NeedsYou } from "./needs.ts";

/** `needs` or `need`, after a subject of this size. */
function verb(amount: number): string {
  return amount === 1 ? "needs" : "need";
}

function audited(report: NightReport): string {
  return count(report.commits.length, "commit") + " audited";
}

/** Such as `5 test pull requests and 1 fix merged`. A fix is one of SonarQube issues. */
function merged(report: NightReport): string {
  const pulls = pullsIn(report, "merged");
  const fixes = pulls.filter(({ source }) => source === "analyst").length;
  const tests = pulls.length - fixes;
  const parts = [...(tests > 0 ? [count(tests, "test pull request")] : []), ...(fixes > 0 ? [count(fixes, "fix", "fixes")] : [])];
  return parts.length === 0 ? "nothing merged" : `${parts.join(" and ")} merged`;
}

function bugsSentence(report: NightReport, needs: NeedsYou): string {
  const bugs = needs.bugs.length;
  const others = needsCount(needs) - bugs;
  const who = others === 0 ? `${count(bugs, "suspected bug")} ${verb(bugs)} you.` : `${count(bugs, "suspected bug")} and ${count(others, "more item")} need you.`;
  return `${who} ${audited(report)}, ${merged(report)}.`;
}

function itemsSentence(needs: NeedsYou): string {
  const total = needsCount(needs);
  const parts = [
    ...(needs.pulls.length > 0 ? [count(needs.pulls.length, "pull request")] : []),
    ...(needs.parked.length > 0 ? [count(needs.parked.length, "parked commit")] : []),
    ...(needs.survivors.length > 0 ? [count(needs.survivors.length, "surviving mutant")] : []),
    ...(needs.issues.length > 0 ? [count(needs.issues.length, "SonarQube issue") + " still open"] : []),
    ...(needs.hotspots.length > 0 ? [count(needs.hotspots.length, "security hotspot")] : []),
    ...(needs.notes.length > 0 ? ["the Slack message"] : []),
  ];
  return `${count(total, "item")} ${verb(total)} you: ${parts.join(", ")}.`;
}

function fixesSentence(report: NightReport): string {
  const gaps = report.mutants.killedByNewTests;
  const closed = gaps > 0 ? `, ${count(gaps, "test gap")} closed` : "";
  return `Nothing needs you. ${audited(report)}, ${merged(report)}${closed}.`;
}

function survivorsSentence({ survivors }: NightReport): string {
  return `Nothing needs you, but ${count(survivors.length, "change")} would go unnoticed by the tests.`;
}

/** No gap is claimed without a commit, or when the mutants of a commit could not be tested. */
function nothingSentence(report: NightReport): string {
  if (report.commits.length === 0) return "Nothing needs you.";
  if (report.untested.length > 0) return `Nothing needs you. ${audited(report)}.`;
  return `Nothing needs you. ${audited(report)} and no gap found.`;
}

function firstSentence(report: NightReport): string {
  const needs = needsYou(report);
  if (needs.bugs.length > 0) return bugsSentence(report, needs);
  if (needsCount(needs) > 0) return itemsSentence(needs);
  if (pullsIn(report, "merged").length > 0) return fixesSentence(report);
  if (report.survivors.length > 0) return survivorsSentence(report);
  return nothingSentence(report);
}

/** The first line of the report: what a person must do, then the numbers. Fixed code, never a model. */
export function headline(report: NightReport): string {
  if (isQuiet(report)) return QUIET;
  const { queued } = report;
  const unfinished = queued > 0 ? ` ${count(queued, "commit")} ${queued === 1 ? "is" : "are"} not finished yet.` : "";
  return `${firstSentence(report)}${unfinished}`;
}
