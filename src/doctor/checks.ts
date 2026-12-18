export type FindingStatus = "ok" | "warn" | "fail";

/** What one check found, and how to fix it when something is wrong. */
export interface Finding {
  name: string;
  status: FindingStatus;
  detail: string;
  fix?: string;
}

/** The result of a check: its name is added by `runChecks`. */
export type CheckResult = Omit<Finding, "name">;

export interface Check {
  name: string;
  /** 30 s when not given. */
  timeoutMs?: number;
  run: () => CheckResult | Promise<CheckResult>;
}

export const DEFAULT_CHECK_TIMEOUT_MS = 30_000;

const ORDER: Readonly<Record<FindingStatus, number>> = { fail: 0, warn: 1, ok: 2 };
const LABEL_WIDTH = 6;

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Runs one check. An error or a timeout is a `fail` of this check only. */
async function runCheck({ name, timeoutMs = DEFAULT_CHECK_TIMEOUT_MS, run }: Check): Promise<Finding> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`no answer within ${String(Math.round(timeoutMs / 1000))} s`));
    }, timeoutMs);
  });
  try {
    return { name, ...(await Promise.race([Promise.resolve().then(run), timeout])) };
  } catch (error) {
    return { name, status: "fail", detail: message(error) };
  } finally {
    // A pending timer would keep the process alive.
    clearTimeout(timer);
  }
}

/** Runs all checks at the same time; the findings are in the order of the checks. */
export function runChecks(checks: readonly Check[]): Promise<Finding[]> {
  return Promise.all(checks.map(runCheck));
}

/** One line per finding, fail first, then warn, then ok, each followed by its fix if it has one. */
export function renderFindings(findings: readonly Finding[]): string[] {
  const sorted = [...findings].sort((a, b) => ORDER[a.status] - ORDER[b.status]);
  return sorted.flatMap(({ name, status, detail, fix }) => {
    const line = `${status.toUpperCase().padEnd(LABEL_WIDTH)}${name}: ${detail}`;
    return fix === undefined ? [line] : [line, `${" ".repeat(LABEL_WIDTH)}fix: ${fix}`];
  });
}

/** 1 when any check failed, else 0: warnings alone do not fail. */
export function findingsExitCode(findings: readonly Finding[]): number {
  return findings.some(({ status }) => status === "fail") ? 1 : 0;
}
