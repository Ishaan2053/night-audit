import type { Mutant } from "../adapters/types.ts";
import type { AnalystBrief } from "../agents/analyst-brief.ts";
import { hasAdvice, type RepairBrief } from "../agents/repair-brief.ts";
import { describeSonarCalls } from "../agents/sonar-tools.ts";
import { readableOutput } from "../report/test-output.ts";
import { REPAIR_ADVICE_TITLE } from "../tirion/prompts.ts";
import type { SonarIssue } from "../sonar/issues.ts";
import { shortSha, type Fix, type IntakeResult } from "./types.ts";

/** A fix that has a commit, so it gets a pull request. */
export type PushedFix = Extract<Fix, { head: string }>;

/** As code, so that GitHub does not act on mentions or on words such as "fixes #1". */
function code(text: string): string {
  return `\`${text.replaceAll("`", "'").replaceAll(/\s+/g, " ")}\``;
}

function section(title: string, items: readonly string[]): string[] {
  return items.length === 0 ? [] : [`## ${title}`, items.map((item) => `- ${item}`).join("\n")];
}

function describeMutant({ file, line, mutator, replacement }: Mutant): string {
  return `${code(`${file}:${String(line)}`)} ${code(mutator)}: replaced with ${code(replacement)}`;
}

function describeIssue({ path, lines, rule, message }: SonarIssue): string {
  const place = lines === undefined ? path : `${path}:${String(lines.start)}`;
  return `${code(place)} ${code(rule)}: ${code(message)}`;
}

const FUZZ_INTRO =
  "Property tests fail on the current code, twice with the same seed. This can be a bug. The tests were not edited to pass: " +
  "please check who is right; the output has the input that breaks the property. The tests need fast-check (TypeScript) or " +
  "Hypothesis (Python), which this repository does not have, so this pull request is never merged: turn the input into a normal test.";

function details(fix: PushedFix): { title: string; parts: string[] } {
  if (fix.state === "suspected-bug") {
    const failures = fix.failures.flatMap(({ file, name, output }) => [
      `### ${code(`${file}: ${name}`)}`,
      `\`\`\`text\n${readableOutput(output).replaceAll("```", "'''")}\n\`\`\``,
    ]);
    if (fix.source === "fuzzer") return { title: "test: suspected bug in", parts: [FUZZ_INTRO, ...failures] };
    const intro = "New tests fail on the current code. This can be a bug. The tests were not edited to pass: please check who is right.";
    return { title: "test: suspected bug in", parts: [intro, ...failures] };
  }
  if (fix.source === "analyst") {
    return { title: "fix: SonarQube issues from", parts: section("Issues", fix.issues.map(describeIssue)) };
  }
  const parts = [
    ...section("Mutants that the new tests kill", fix.killed.map(describeMutant)),
    ...section("Mutants that still survive", fix.unkilled.map(describeMutant)),
  ];
  return { title: "test: kill surviving mutants from", parts };
}

/** What the second agent said. It only advises, so the merge does not depend on it. */
function reviewLine(fix: PushedFix): string[] {
  if (fix.state !== "ready" || fix.review === undefined) return [];
  const { state, reason, rounds } = fix.review;
  const said = state === "unavailable" ? `Not reviewed by a second agent: ${code(reason)}` : `Reviewed by a second agent: ${state}: ${code(reason)}`;
  const again = rounds >= 2 ? " Tirion changed this version after an earlier objection." : "";
  return [`${said}\n\nThe review only advises; the merge policy decides as without it.${again}`];
}

/** Which SonarQube tools the Analyst's agent called for the advice that Tirion read. */
function adviceLines(brief: AnalystBrief | undefined): string[] {
  // Without a model there was no advice; an older ledger did not record the calls.
  if (brief?.use.source !== "model" || (brief.sonarCalls as AnalystBrief["sonarCalls"] | undefined) === undefined) return [];
  return section("The analyst's advice", [describeSonarCalls(brief.sonarCalls)]);
}

/** What the repair agent advised, or why Tirion gets the failures alone. */
function repairAdviceLines(brief: RepairBrief | undefined): string[] {
  if (brief === undefined) return [];
  if (!hasAdvice(brief)) {
    const why = brief.use.reason === undefined ? "" : `: ${code(brief.use.reason)}`;
    return [`The repair agent gave no advice${why}. Tirion gets the failures alone.`];
  }
  const items = [
    ...(brief.cause === "" ? [] : [`Likely cause: ${code(brief.cause)}`]),
    ...brief.steps.map((step, index) => `Step ${String(index + 1)}: ${code(step)}`),
    ...(brief.issueKeys.length === 0 ? [] : [`Issues to fix first: ${brief.issueKeys.map(code).join(", ")}`]),
    describeSonarCalls(brief.sonarCalls, "The repair agent"),
  ];
  return [...section(REPAIR_ADVICE_TITLE, items), "The advice only adds to the failures that Tirion reads; the merge policy decides as without it."];
}

/** The comment that announces the repair: the pull request goes back to Tirion once. */
export function repairComment(first: string, brief: RepairBrief | undefined): string {
  const intro = `Night Audit sends this pull request back to Tirion for one repair: ${code(first)}.`;
  return [intro, ...repairAdviceLines(brief)].join("\n\n");
}

export function pullText(fix: PushedFix, sha: string, { subject }: IntakeResult, brief?: AnalystBrief): { title: string; body: string } {
  const { title, parts } = details(fix);
  const intro = `Night Audit checked ${sha} (${code(subject)}). Tirion wrote this change without supervision.`;
  return { title: `${title} ${shortSha(sha)}`, body: [intro, ...parts, ...adviceLines(brief), ...reviewLine(fix)].join("\n\n") };
}
