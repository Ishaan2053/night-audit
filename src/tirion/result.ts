/** The fields of `tirion --format result-json` that Night Audit reads. */
export interface TirionResult {
  finalText: string;
  outcome: string;
  /** Why the run stopped early, such as `step_limit`. Empty when Tirion gives no reason. */
  reason: string;
  /** `exit_classification`, such as `permission_fail` or `budget_cap`. */
  classification: string;
  error: string;
  /** Empty when the run failed before it had a session. */
  sessionId: string;
}

export type TirionExit =
  | "ok"
  | "failed"
  | "usage-error"
  | "not-found"
  | "connection-lost"
  | "interrupted"
  | "timeout"
  | "unknown";

// From the "Exit codes" section of `tirion --help`. 143 also covers SIGTERM.
const EXIT_CODES: ReadonlyMap<number, TirionExit> = new Map([
  [0, "ok"],
  [1, "failed"],
  [2, "usage-error"],
  [3, "not-found"],
  [75, "connection-lost"],
  [130, "interrupted"],
  [143, "timeout"],
]);

export function describeTirionExit(code: number): TirionExit {
  return EXIT_CODES.get(code) ?? "unknown";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function optionalString(value: unknown, field: string): string {
  // A run that stops early leaves fields out.
  return value == null ? "" : requireString(value, field);
}

function requireString(value: unknown, field: string): string {
  if (typeof value !== "string") throw new Error(`Tirion result has no string "${field}"`);
  return value;
}

/** Parses the stdout of a `--format result-json` run. Throws when it is not such a result. */
export function parseTirionResult(stdout: string): TirionResult {
  let value: unknown;
  try {
    value = JSON.parse(stdout);
  } catch (error) {
    throw new Error(`Tirion output is not JSON (${String(stdout.length)} characters)`, { cause: error });
  }
  if (!isRecord(value)) throw new Error("Tirion result is not a JSON object");
  // `outcome` is an object with a `status`; a plain string is accepted too.
  const outcome = isRecord(value["outcome"]) ? value["outcome"] : { status: value["outcome"] };
  return {
    finalText: optionalString(value["final_text"], "final_text"),
    outcome: requireString(outcome["status"], "outcome"),
    reason: optionalString(outcome["reason"], "outcome.reason"),
    classification: optionalString(value["exit_classification"], "exit_classification"),
    error: optionalString(value["error"], "error"),
    sessionId: optionalString(value["session_id"], "session_id"),
  };
}
