import type { PullRequestChecks } from "../git/github.ts";
import { createRedactor } from "../report/redact.ts";
import type { GateCondition } from "../sonar/client.ts";
import type { SonarIssue } from "../sonar/issues.ts";
import { describeError } from "./failure.ts";
import type { PipelineDeps } from "./types.ts";

/** How long SonarQube may take to analyse the head of the pull request. */
export const GATE_WAIT_MS = 120_000;
const LOG_LINES = 80;
const LOG_CHARACTERS = 6000;

export interface FailedCheck {
  name: string;
  url?: string;
  /** The end of the job's log, redacted. Missing for a check without a job and when the log could not be read. */
  log?: string;
}

/** Why CI or the quality gate failed on a pull request. Every text in it came from outside. */
export interface GateFailure {
  checks: FailedCheck[];
  /** The conditions of the quality gate that failed. */
  conditions: GateCondition[];
  /** New issues on the pull request, when the quality gate did not pass. */
  issues: SonarIssue[];
}

export type FailureDeps = Pick<PipelineDeps, "pulls" | "sonar" | "log" | "redact">;

const TIMESTAMP = /^\uFEFF?\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z ?/;

/** The job of GitHub Actions in a check's URL, such as `…/actions/runs/1/job/2`. */
export function jobOf(url: string | undefined): string | undefined {
  return url === undefined ? undefined : /\/actions\/runs\/\d+\/job\/(\d+)/.exec(url)?.[1];
}

/**
 * The last lines of a job's log up to its last `##[error]`, or up to its end, without timestamps.
 * Redacted before it is cut, so that a cut cannot leave half a secret that no pattern finds.
 */
export function logExcerpt(log: string, redact: (text: string) => string): string {
  const lines = redact(log)
    .split(/\r?\n/)
    .map((line) => line.replace(TIMESTAMP, ""));
  while (lines.at(-1) === "") lines.pop();
  const error = lines.findLastIndex((line) => line.includes("##[error]"));
  const end = error === -1 ? lines.length : error + 1;
  const text = lines.slice(Math.max(0, end - LOG_LINES), end).join("\n");
  return text.slice(-LOG_CHARACTERS);
}

async function describeCheck(deps: FailureDeps, redact: (text: string) => string, check: PullRequestChecks["checks"][number]): Promise<FailedCheck> {
  const { name, url } = check;
  const failed: FailedCheck = { name, ...(url !== undefined && { url }) };
  const job = jobOf(url);
  if (job === undefined) return failed;
  try {
    return { ...failed, log: logExcerpt(await deps.pulls.jobLog(job), redact) };
  } catch (error) {
    deps.log(`could not read the log of ${name}: ${redact(describeError(error))}`);
    return failed;
  }
}

type GateFindings = Pick<GateFailure, "conditions" | "issues">;

/** SonarQube's own check can be what made CI red, so the gate is always asked. */
async function askGate(deps: FailureDeps, redact: (text: string) => string, number: number, head: string): Promise<GateFindings> {
  const target = { pullRequest: number };
  try {
    await deps.sonar.waitForAnalysis(target, head, GATE_WAIT_MS);
    const gate = await deps.sonar.qualityGate(target);
    const conditions = gate.conditions.filter(({ passed }) => !passed);
    if (gate.status === "passed") return { conditions, issues: [] };
    try {
      return { conditions, issues: await deps.sonar.newIssues(target) };
    } catch (error) {
      deps.log(`could not read the new issues of pull request #${String(number)}: ${redact(describeError(error))}`);
      return { conditions, issues: [] };
    }
  } catch (error) {
    deps.log(`could not read the quality gate of pull request #${String(number)}: ${redact(describeError(error))}`);
    return { conditions: [], issues: [] };
  }
}

/**
 * What failed on a pull request whose head is `head`: the failed checks with the end of their logs,
 * the failed conditions of the quality gate and the new SonarQube issues. Undefined when nothing was
 * found. A request that fails is logged and left out; this never throws for one.
 */
export async function collectFailure(
  deps: FailureDeps,
  number: number,
  head: string,
  checks: PullRequestChecks["checks"],
): Promise<GateFailure | undefined> {
  const redact = deps.redact ?? createRedactor();
  const failed: FailedCheck[] = [];
  for (const check of checks.filter(({ state }) => state === "failed")) failed.push(await describeCheck(deps, redact, check));
  const { conditions, issues } = await askGate(deps, redact, number, head);
  if (failed.length === 0 && conditions.length === 0 && issues.length === 0) return undefined;
  return { checks: failed, conditions, issues };
}
