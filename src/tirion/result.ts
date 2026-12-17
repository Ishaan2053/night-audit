/** The fields of `tirion --format result-json` that Night Audit reads. */
export interface TirionResult {
  finalText: string;
  outcome: string;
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
  const outcome = isRecord(value["outcome"]) ? value["outcome"]["status"] : value["outcome"];
  return {
    // A run that stops before it answers has no final text.
    finalText: value["final_text"] == null ? "" : requireString(value["final_text"], "final_text"),
    outcome: requireString(outcome, "outcome"),
    sessionId: requireString(value["session_id"], "session_id"),
  };
}
