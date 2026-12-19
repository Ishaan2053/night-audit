import { asRecord, asText } from "../adapters/json.ts";
import { touches, type IssueLocation, type TouchedFile } from "./issues.ts";
import { hotspotUrl } from "./links.ts";

/** A security hotspot: code that a person has to review. It is never sent to Tirion to fix. */
export interface SonarHotspot extends IssueLocation {
  key: string;
  /** Such as `typescript:S2068`. */
  rule: string;
  message: string;
  /** `HIGH`, `MEDIUM` or `LOW`. */
  vulnerabilityProbability: string;
  /** Such as `auth`. */
  securityCategory: string;
  /** Its page on SonarQube Cloud. */
  url: string;
}

function linesOf(hotspot: Record<string, unknown>): IssueLocation["lines"] {
  const { startLine, endLine } = asRecord(hotspot["textRange"]);
  if (typeof startLine === "number" && typeof endLine === "number") return { start: startLine, end: endLine };
  const line = hotspot["line"];
  return typeof line === "number" ? { start: line, end: line } : undefined;
}

/** Reads one item of `hotspots` from `api/hotspots/search`. */
export function parseHotspot(value: unknown, projectKey: string): SonarHotspot {
  const hotspot = asRecord(value);
  const component = asText(hotspot["component"]);
  const key = asText(hotspot["key"]);
  return {
    key,
    // `ruleKey` in the reply of SonarQube Cloud; `rule` is an object in some versions of the server.
    rule: asText(hotspot["ruleKey"]) || asText(asRecord(hotspot["rule"])["key"]),
    message: asText(hotspot["message"]),
    vulnerabilityProbability: asText(hotspot["vulnerabilityProbability"]),
    securityCategory: asText(hotspot["securityCategory"]),
    path: component.startsWith(`${projectKey}:`) ? component.slice(projectKey.length + 1) : "",
    lines: linesOf(hotspot),
    url: hotspotUrl(projectKey, key),
  };
}

/** The hotspots on a touched line, by the same rule as the issues. */
export function hotspotsOnTouchedLines(hotspots: readonly SonarHotspot[], files: readonly TouchedFile[]): SonarHotspot[] {
  return hotspots.filter((hotspot) => touches(hotspot, files));
}
