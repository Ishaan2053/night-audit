/** Anything that survives a round trip through JSON. Undefined properties are dropped. */
export type JsonValue =
  | string
  | number
  | boolean
  | null
  | readonly JsonValue[]
  | { readonly [key: string]: JsonValue | undefined };

/** `sha:stage` */
export type StepKey = `${string}:${string}`;
/** `sha:stage:effect` */
export type EffectKey = `${string}:${string}:${string}`;

export type LedgerEvent =
  | { type: "queued"; sha: string }
  | { type: "step"; key: string; state: "started" }
  | { type: "step"; key: string; state: "done"; result: JsonValue }
  | { type: "step"; key: string; state: "parked"; reason: string }
  | { type: "effect"; key: string; state: "started" }
  | { type: "effect"; key: string; state: "done"; result: JsonValue };

/** One line of the ledger file; `at` is an ISO 8601 UTC time. */
export type LedgerEntry = LedgerEvent & { at: string };

const PART = String.raw`[^:\s]+`;
const SHA = new RegExp(`^${PART}$`);
const STEP_KEY = new RegExp(`^${PART}:${PART}$`);
const EFFECT_KEY = new RegExp(`^${PART}:${PART}:${PART}$`);

export function isSha(value: unknown): boolean {
  return typeof value === "string" && SHA.test(value);
}

export function isStepKey(value: unknown): value is StepKey {
  return typeof value === "string" && STEP_KEY.test(value);
}

export function isEffectKey(value: unknown): value is EffectKey {
  return typeof value === "string" && EFFECT_KEY.test(value);
}

function hasValidState(entry: Record<string, unknown>): boolean {
  switch (entry["state"]) {
    case "started":
      return true;
    case "done":
      return entry["result"] !== undefined;
    case "parked":
      return entry["type"] === "step" && typeof entry["reason"] === "string";
    default:
      return false;
  }
}

function isEntry(value: unknown): value is LedgerEntry {
  if (typeof value !== "object" || value === null) return false;
  const entry = value as Record<string, unknown>;
  if (typeof entry["at"] !== "string") return false;
  switch (entry["type"]) {
    case "queued":
      return isSha(entry["sha"]);
    case "step":
      return isStepKey(entry["key"]) && hasValidState(entry);
    case "effect":
      return isEffectKey(entry["key"]) && hasValidState(entry);
    default:
      return false;
  }
}

/** The entry on one line of the file; undefined when the line is not a ledger entry. */
export function parseEntry(line: string): LedgerEntry | undefined {
  try {
    const value: unknown = JSON.parse(line);
    return isEntry(value) ? value : undefined;
  } catch {
    return undefined;
  }
}
