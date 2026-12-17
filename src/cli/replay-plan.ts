import { duration } from "../heartbeat/format.ts";
import { shortSha } from "../pipeline/types.ts";
import type { PlannedCommit, ReplayPlan } from "../replay/plan.ts";

const MAX_SUBJECT_LENGTH = 60;

export interface Interval {
  /** As given, such as `20m`. */
  text: string;
  ms: number;
}

/** Subjects and paths come from upstream: they must not break the table or control the terminal. */
function oneLine(text: string): string {
  return text.replaceAll(/\p{Cc}+/gu, " ");
}

function table(commits: readonly PlannedCommit[]): string[] {
  const subjects = commits.map(({ subject }) => oneLine(subject).slice(0, MAX_SUBJECT_LENGTH));
  const width = Math.max("Subject".length, ...subjects.map((subject) => subject.length));
  const row = (sha: string, files: string, lines: string, subject: string, pick: string): string =>
    `${sha.padEnd(7)}  ${files.padStart(5)}  ${lines.padStart(5)}  ${subject.padEnd(width)}  ${pick}`;
  return [
    row("Commit", "Files", "Lines", "Subject", "Pick"),
    ...commits.map(({ sha, files, lines, pick }, index) =>
      row(shortSha(sha), String(files), String(lines), subjects[index] ?? "", oneLine(pick)),
    ),
    "",
  ];
}

/** The output of `nightaudit replay --plan`. Files and lines are those in scope. */
export function planLines({ commits, applied, skipped }: ReplayPlan, interval: Interval): string[] {
  const clean = commits.filter(({ pick }) => pick === "clean").length;
  return [
    ...(commits.length === 0 ? [] : table(commits)),
    `Already done:     ${String(applied)} replayed, ${String(skipped)} skipped`,
    `Remaining:        ${String(commits.length)}`,
    `Code in scope:    ${String(commits.filter(({ files }) => files > 0).length)}`,
    `Will be skipped:  ${String(commits.length - clean)}`,
    `Clean ones last:  ${duration(clean * interval.ms)} (${String(clean)} at one per ${interval.text})`,
  ];
}
