import { asArray, asRecord, type JsonRecord } from "../adapters/json.ts";
import type { FileRanges } from "../adapters/types.ts";

interface PartlyCovered {
  line: number;
  covered?: number;
  total?: number;
}

interface Coverage {
  linePercent: number;
  branchPercent?: number;
  uncovered: number[];
  partly: PartlyCovered[];
}

const asNumber = (value: unknown): number | undefined => (typeof value === "number" && Number.isFinite(value) ? value : undefined);

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function partlyCovered(entry: JsonRecord): PartlyCovered[] {
  const line = asNumber(entry["lineNumber"]);
  if (line === undefined) return [];
  const covered = asNumber(entry["coveredConditions"]);
  const total = asNumber(entry["totalConditions"]);
  return [{ line, ...(covered !== undefined && { covered }), ...(total !== undefined && { total }) }];
}

/** The answer of `get_file_coverage_details`, or undefined when it has another shape. */
function parseCoverage(text: string): Coverage | undefined {
  const answer = asRecord(parseJson(text));
  const summary = asRecord(answer["summary"]);
  const linePercent = asNumber(summary["lineCoveragePercent"]);
  if (linePercent === undefined) return undefined;
  const branchPercent = asNumber(summary["branchCoveragePercent"]);
  return {
    linePercent,
    ...(branchPercent !== undefined && { branchPercent }),
    uncovered: asArray(answer["uncoveredLines"]).flatMap((entry) => asNumber(asRecord(entry)["lineNumber"]) ?? []),
    partly: asArray(answer["partiallyConditionalLines"]).flatMap((entry) => partlyCovered(asRecord(entry))),
  };
}

function summaryLine({ path }: FileRanges, { linePercent, branchPercent }: Coverage): string {
  const branches = branchPercent === undefined ? "" : `, branch coverage ${String(branchPercent)}%`;
  return `${path}: line coverage ${String(linePercent)}%${branches}.`;
}

function describePartly({ line, covered, total }: PartlyCovered): string {
  return covered === undefined || total === undefined ? String(line) : `${String(line)} (${String(covered)} of ${String(total)} conditions covered)`;
}

function changedLines(file: FileRanges, coverage: Coverage): string[] {
  const inChange = (line: number): boolean => file.ranges.some(({ start, end }) => start <= line && line <= end);
  const uncovered = coverage.uncovered.filter(inChange);
  const partly = coverage.partly.filter(({ line }) => inChange(line));
  const outside = coverage.uncovered.length - uncovered.length;
  const lines: string[] = [];
  if (uncovered.length > 0) lines.push(`Uncovered changed lines: ${uncovered.join(", ")}.`);
  if (partly.length > 0) lines.push(`Partly covered changed lines: ${partly.map(describePartly).join(", ")}.`);
  if (lines.length === 0) lines.push("No uncovered or partly covered line in the change.");
  if (outside > 0) lines.push(`${String(outside)} other uncovered line${outside === 1 ? "" : "s"} outside the change.`);
  return lines;
}

/**
 * The coverage of the changed lines of `file`, from the JSON text of `get_file_coverage_details`.
 * The server cannot filter by lines, so this is done here. Undefined when the text has another shape.
 */
export function coverageOfChange(file: FileRanges, text: string): string | undefined {
  const coverage = parseCoverage(text);
  if (coverage === undefined) return undefined;
  return [summaryLine(file, coverage), ...changedLines(file, coverage)].join("\n");
}
