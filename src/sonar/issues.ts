import { asArray, asRecord, asText, type JsonRecord } from "../adapters/json.ts";
import { SEVERITIES, type NightAuditConfig } from "../config/schema.ts";
import type { ChangedFile, LineRange } from "../git/diff.ts";

export interface IssueLocation {
  /** Relative to the repository root. Empty for an issue about the project as a whole. */
  path: string;
  /** Undefined for an issue about the file as a whole. */
  lines: LineRange | undefined;
}

export interface SonarIssue extends IssueLocation {
  key: string;
  /** Such as `typescript:S3776`. */
  rule: string;
  message: string;
  /** `BLOCKER`, `CRITICAL`, `MAJOR`, `MINOR` or `INFO`. */
  severity: string;
  /** `BUG`, `VULNERABILITY` or `CODE_SMELL`. */
  type: string;
  /** Other places that are part of the issue, such as each branch of a function that is too complex. */
  related: IssueLocation[];
}

/** What the filter needs to know about a changed file. */
export type TouchedFile = Pick<ChangedFile, "path" | "ranges">;

function parseLocation(value: JsonRecord, projectKey: string): IssueLocation {
  const component = asText(value["component"]);
  const { startLine, endLine } = asRecord(value["textRange"]);
  return {
    path: component.startsWith(`${projectKey}:`) ? component.slice(projectKey.length + 1) : "",
    lines:
      typeof startLine === "number" && typeof endLine === "number" ? { start: startLine, end: endLine } : undefined,
  };
}

/** Reads one item of `issues` from `api/issues/search`. */
export function parseIssue(value: unknown, projectKey: string): SonarIssue {
  const issue = asRecord(value);
  const locations = asArray(issue["flows"]).flatMap((flow) => asArray(asRecord(flow)["locations"]));
  return {
    ...parseLocation(issue, projectKey),
    key: asText(issue["key"]),
    rule: asText(issue["rule"]),
    message: asText(issue["message"]),
    severity: asText(issue["severity"]),
    type: asText(issue["type"]),
    related: locations.map((location) => parseLocation(asRecord(location), projectKey)),
  };
}

/** Whether the location is in a touched file and, unless it is about the whole file, on a touched line. */
export function touches({ path, lines }: IssueLocation, files: readonly TouchedFile[]): boolean {
  const file = files.find((candidate) => candidate.path === path);
  if (file === undefined) return false;
  return lines === undefined || file.ranges.some(({ start, end }) => start <= lines.end && lines.start <= end);
}

/**
 * The issues with at least one location on a touched line. Related locations count: SonarQube
 * reports a function that is too complex at its name, not at the lines that made it so.
 */
export function issuesOnTouchedLines(issues: readonly SonarIssue[], files: readonly TouchedFile[]): SonarIssue[] {
  return issues.filter((issue) => [issue, ...issue.related].some((location) => touches(location, files)));
}

/**
 * The issues that the team wants fixed, by `sonar.minSeverity` and `sonar.ignoreRules`. A severity that
 * is not in the list is never too low: what is not understood is not dropped.
 */
export function wantedIssues(
  issues: readonly SonarIssue[],
  { minSeverity, ignoreRules }: Pick<NightAuditConfig["sonar"], "minSeverity" | "ignoreRules">,
): SonarIssue[] {
  const tooLow: readonly string[] = SEVERITIES.slice(0, SEVERITIES.indexOf(minSeverity));
  return issues.filter(({ severity, rule }) => !tooLow.includes(severity) && !ignoreRules.includes(rule));
}
