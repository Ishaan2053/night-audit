import { asArray, asRecord, asText, type JsonRecord } from "../adapters/json.ts";
import { inMinutes, systemClock, type Clock } from "../clock.ts";
import { SonarApi, type Params } from "./api.ts";
import { isTemporary, SonarError } from "./errors.ts";
import { hotspotsOnTouchedLines, parseHotspot, type SonarHotspot } from "./hotspots.ts";
import { issuesOnTouchedLines, parseIssue, type SonarIssue, type TouchedFile } from "./issues.ts";

const ISSUES_PER_PAGE = 500;
/** The most keys in one request of `issueStates`, so that one page has them all. */
export const KEYS_PER_REQUEST = 500;
/** `api/issues/search` does not return more than this. */
const MAX_ISSUES = 10_000;
const FIRST_POLL_DELAY_MS = 5000;
const MAX_POLL_DELAY_MS = 60_000;

/** The Free plan analyses only `main` and pull requests that target `main`. */
export type AnalysisTarget = { pullRequest: number } | { branch: string };

export interface Analysis {
  /** Full SHA of the analysed commit; for a pull request, its head commit. */
  commit: string;
  date: string;
}

export interface GateCondition {
  /** Such as `new_coverage`. */
  metric: string;
  passed: boolean;
  actual: string;
  threshold: string;
}

export interface QualityGate {
  /** `none` when no quality gate was computed. Only `passed` means it is safe to merge. */
  status: "passed" | "failed" | "none";
  conditions: GateCondition[];
}

export interface SonarClientOptions {
  projectKey: string;
  /** The value of `SONAR_TOKEN`; `loadConfig` reads it. */
  token: string | undefined;
  clock?: Clock;
  baseUrl?: string;
  requestTimeoutMs?: number;
}

function describe(target: AnalysisTarget): string {
  return "branch" in target ? `branch ${target.branch}` : `pull request #${String(target.pullRequest)}`;
}

function targetParams(target: AnalysisTarget): Params {
  return "branch" in target ? { branch: target.branch } : { pullRequest: String(target.pullRequest) };
}

function listIn(reply: JsonRecord, field: string, path: string): JsonRecord[] {
  const list = reply[field];
  if (!Array.isArray(list)) throw new SonarError("invalid-response", `${path}: the reply has no "${field}"`);
  return list.map(asRecord);
}

/** What SonarQube says about an issue after its fix was merged. `unknown`: it did not say, or a person resolved it. */
export type IssueState = "open" | "closed" | "unknown";

/**
 * `issueStatus` is the field of SonarQube Cloud; `status` and `resolution` are the older ones. Only
 * `FIXED` and `REMOVED` mean that the code changed: a false positive or an accepted issue is a person's word.
 */
export function issueStateOf(issue: JsonRecord): IssueState {
  const { issueStatus, resolution, status } = issue;
  if (typeof issueStatus === "string") {
    if (issueStatus === "FIXED") return "closed";
    return ["OPEN", "CONFIRMED"].includes(issueStatus) ? "open" : "unknown";
  }
  if (resolution === "FIXED" || resolution === "REMOVED") return "closed";
  return resolution === undefined && ["OPEN", "CONFIRMED", "REOPENED"].includes(asText(status)) ? "open" : "unknown";
}

function chunks<T>(items: readonly T[], size: number): T[][] {
  return Array.from({ length: Math.ceil(items.length / size) }, (_, index) => items.slice(index * size, (index + 1) * size));
}

function totalOf(reply: JsonRecord, path: string): number {
  const { total } = asRecord(reply["paging"]);
  if (typeof total !== "number") throw new SonarError("invalid-response", `${path}: the reply has no total`);
  return total;
}

function parseCondition(value: unknown): GateCondition {
  const condition = asRecord(value);
  return {
    metric: asText(condition["metricKey"]),
    passed: condition["status"] === "OK",
    actual: asText(condition["actualValue"]),
    threshold: asText(condition["errorThreshold"]),
  };
}

/** One project on SonarQube Cloud. Every method throws a `SonarError` when it has no answer. */
export class SonarClient {
  readonly #api: SonarApi;
  readonly #projectKey: string;
  readonly #clock: Clock;

  constructor(options: SonarClientOptions) {
    const { projectKey, token, clock = systemClock } = options;
    const { baseUrl = "https://sonarcloud.io/api", requestTimeoutMs = 30_000 } = options;
    this.#api = new SonarApi({ token, clock, baseUrl, requestTimeoutMs });
    this.#projectKey = projectKey;
    this.#clock = clock;
  }

  /**
   * Open issues on new code. With `touched`, only those on lines a commit touched: pass the
   * result of `diffFiles`. Its line numbers must be those of the analysed commit, which
   * `waitForAnalysis` returns.
   */
  async newIssues(target: AnalysisTarget, touched?: readonly TouchedFile[]): Promise<SonarIssue[]> {
    // The search finds "no issues" in projects and pull requests that do not exist.
    const analyses = await this.#analyses(target, (path, params) => this.#api.get(path, params));
    if (analyses.length === 0) {
      throw new SonarError("not-analysed", `SonarQube has no analysis of ${describe(target)}`);
    }
    const issues = await this.#searchIssues(target);
    return touched === undefined ? issues : issuesOnTouchedLines(issues, touched);
  }

  /**
   * What SonarQube says now about each issue, by key. A key that it does not return, such as one
   * removed by its housekeeping, is `unknown`. At most `KEYS_PER_REQUEST` keys per request.
   */
  async issueStates(keys: readonly string[]): Promise<Map<string, IssueState>> {
    const path = "issues/search";
    const unique = [...new Set(keys)];
    const states = new Map<string, IssueState>(unique.map((key) => [key, "unknown"]));
    for (const chunk of chunks(unique, KEYS_PER_REQUEST)) {
      const reply = await this.#api.get(path, { issues: chunk.join(","), ps: String(KEYS_PER_REQUEST) });
      for (const issue of listIn(reply, "issues", path)) {
        const key = asText(issue["key"]);
        if (states.has(key)) states.set(key, issueStateOf(issue));
      }
    }
    return states;
  }

  /**
   * Security hotspots on new code of the main branch that nobody reviewed yet, on touched lines only.
   * `api/hotspots/search` has no `branch` on SonarQube Cloud: never use this for a pull request.
   */
  async newHotspots(touched: readonly TouchedFile[]): Promise<SonarHotspot[]> {
    const files = touched.filter(({ ranges }) => ranges.length > 0).map(({ path }) => path);
    if (files.length === 0) return [];
    const path = "hotspots/search";
    const params = {
      projectKey: this.#projectKey,
      sinceLeakPeriod: "true",
      status: "TO_REVIEW",
      files: files.join(","),
      ps: String(ISSUES_PER_PAGE),
    };
    const hotspots: SonarHotspot[] = [];
    for (let page = 1; ; page += 1) {
      const reply = await this.#api.get(path, { ...params, p: String(page) });
      const found = listIn(reply, "hotspots", path);
      const total = totalOf(reply, path);
      hotspots.push(...found.map((hotspot) => parseHotspot(hotspot, this.#projectKey)));
      if (hotspots.length >= total || found.length === 0) return hotspotsOnTouchedLines(hotspots, touched);
    }
  }

  async qualityGate(target: AnalysisTarget): Promise<QualityGate> {
    const path = "qualitygates/project_status";
    const reply = await this.#api.get(path, { projectKey: this.#projectKey, ...targetParams(target) });
    const { status, conditions } = asRecord(reply["projectStatus"]);
    if (typeof status !== "string") {
      throw new SonarError("invalid-response", `${path}: the reply has no quality gate status`);
    }
    // Anything not known to be good counts as failed.
    const known: Readonly<Record<string, QualityGate["status"]>> = { OK: "passed", NONE: "none" };
    return { status: known[status] ?? "failed", conditions: asArray(conditions).map(parseCondition) };
  }

  /**
   * Waits until SonarQube has analysed exactly this commit. Rate limits and lost connections
   * count as "not yet". The last check is made when the time is up.
   */
  async waitForAnalysis(target: AnalysisTarget, commitSha: string, timeoutMs: number): Promise<Analysis> {
    // An abbreviated SHA would never match and use up the whole timeout.
    if (!/^[0-9a-f]{40}$/.test(commitSha)) throw new RangeError(`not a full commit SHA: ${commitSha}`);
    const deadline = this.#clock.now().getTime() + timeoutMs;
    for (let delay = FIRST_POLL_DELAY_MS; ; delay = Math.min(delay * 2, MAX_POLL_DELAY_MS)) {
      const { analyses, problem } = await this.#poll(target);
      const found = analyses.find(({ commit }) => commit === commitSha);
      if (found !== undefined) return found;
      const left = deadline - this.#clock.now().getTime();
      if (left <= 0) {
        const last = problem?.message ?? `the latest analysis is of ${analyses[0]?.commit ?? "nothing"}`;
        const message = `SonarQube did not analyse ${commitSha} on ${describe(target)} within ${inMinutes(timeoutMs)}: ${last}`;
        throw new SonarError("timeout", message, { cause: problem });
      }
      await this.#clock.sleep(Math.min(left, Math.max(delay, problem?.retryAfterMs ?? 0)));
    }
  }

  async #poll(target: AnalysisTarget): Promise<{ analyses: Analysis[]; problem?: SonarError }> {
    try {
      return { analyses: await this.#analyses(target, (path, params) => this.#api.getOnce(path, params)) };
    } catch (error) {
      if (!isTemporary(error)) throw error;
      return { analyses: [], problem: error };
    }
  }

  /** Newest first. SonarQube keeps the history of a branch, but only the last one of a pull request. */
  async #analyses(
    target: AnalysisTarget,
    get: (path: string, params: Params) => Promise<JsonRecord>,
  ): Promise<Analysis[]> {
    const project = this.#projectKey;
    if ("branch" in target) {
      const path = "project_analyses/search";
      const reply = await get(path, { project, branch: target.branch, ps: "100" });
      return listIn(reply, "analyses", path).map(({ revision, date }) => ({
        commit: asText(revision),
        date: asText(date),
      }));
    }
    const path = "project_pull_requests/list";
    return listIn(await get(path, { project }), "pullRequests", path)
      .filter(({ key }) => key === String(target.pullRequest))
      .map(({ commit, analysisDate }) => ({ commit: asText(asRecord(commit)["sha"]), date: asText(analysisDate) }));
  }

  async #searchIssues(target: AnalysisTarget): Promise<SonarIssue[]> {
    const path = "issues/search";
    const params = {
      componentKeys: this.#projectKey,
      ...targetParams(target),
      // A pull request has only new issues.
      ...("branch" in target && { sinceLeakPeriod: "true" }),
      resolved: "false",
      s: "FILE_LINE",
      asc: "true",
      ps: String(ISSUES_PER_PAGE),
    };
    const issues: SonarIssue[] = [];
    for (let page = 1; ; page += 1) {
      const reply = await this.#api.get(path, { ...params, p: String(page) });
      const found = listIn(reply, "issues", path);
      const total = totalOf(reply, path);
      if (total > MAX_ISSUES) {
        const problem = `${String(total)} new issues on ${describe(target)}`;
        throw new SonarError("too-many-issues", `${problem}; SonarQube lists at most ${String(MAX_ISSUES)}`);
      }
      issues.push(...found.map((issue) => parseIssue(issue, this.#projectKey)));
      if (issues.length >= total) return issues;
      if (found.length === 0) throw new SonarError("invalid-response", `${path}: the list of issues is incomplete`);
    }
  }
}
