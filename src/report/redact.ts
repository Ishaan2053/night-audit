import type { JsonValue, LedgerEntry } from "../ledger/entries.ts";

const MASK = "[redacted]";

/** Shorter values are too likely to be part of ordinary text. */
const MIN_SECRET_LENGTH = 8;

/** What to look for, and what to put in its place. */
const PATTERNS: readonly (readonly [RegExp, string])[] = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g, MASK],
  [/https:\/\/hooks\.slack(?:-gov)?\.com\/[^\s"'<>`]+/g, MASK],
  [/:\/\/[^/@\s]+@/g, `://${MASK}@`],
  // GitHub, SonarQube, Slack, model providers, AWS, Google, GitLab, npm, PyPI.
  [/\bgh[a-z]_[A-Za-z0-9]{10,}/g, MASK],
  [/\bgithub_pat_\w{10,}/g, MASK],
  [/\bsq[a-z]_[A-Za-z0-9]{10,}/g, MASK],
  [/\bx(?:ox[a-z]|app)-[\w-]{8,}/g, MASK],
  [/\bsk-[\w-]{10,}/g, MASK],
  [/\bA(?:KIA|SIA)[A-Z0-9]{12,}/g, MASK],
  [/\bAIza[\w-]{20,}/g, MASK],
  [/\bglpat-[\w-]{10,}/g, MASK],
  [/\bnpm_[A-Za-z0-9]{20,}/g, MASK],
  [/\bpypi-[\w-]{20,}/g, MASK],
  // JSON Web Tokens.
  [/\beyJ[\w-]{8,}\.[\w-]{4,}(?:\.[\w-]*)?/g, MASK],
  [/(\bauthorization["']?\s*[:=]\s*["']?\w+\s+)[^\s"']+/gi, `$1${MASK}`],
  [/(\bbearer\s+)[\w.~+/=-]{16,}/gi, `$1${MASK}`],
  [/((?:token|secret|password|passwd|api[_-]?key)["']?\s*[:=]\s*["']?)[^\s"',;[]{8,}/gi, `$1${MASK}`],
  // Older SonarQube tokens look like a commit SHA. Seven characters name a commit and are no token.
  [/\b([0-9a-f]{7})[0-9a-f]{25,}\b/g, "$1"],
];

/**
 * Returns a function that removes the given secrets, and everything that looks like one, from a
 * text. The output of tests and tools can contain secrets that Night Audit does not know.
 */
export function createRedactor(secrets: readonly (string | undefined)[] = []): (text: string) => string {
  const known = secrets.filter((secret) => secret !== undefined && secret.length >= MIN_SECRET_LENGTH) as string[];
  return (text) => {
    const masked = known.reduce((result, secret) => result.replaceAll(secret, MASK), text);
    return PATTERNS.reduce((result, [pattern, mask]) => result.replace(pattern, mask), masked);
  };
}

function redactValue(value: JsonValue, redact: (text: string) => string): JsonValue {
  if (typeof value === "string") return redact(value);
  if (typeof value !== "object" || value === null) return value;
  if (Array.isArray(value)) return (value as readonly JsonValue[]).map((item) => redactValue(item, redact));
  const fields = Object.entries(value).map(([key, item]) => [key, item === undefined ? item : redactValue(item, redact)]);
  return Object.fromEntries(fields) as JsonValue;
}

/** Redacts all text that came from outside. Keys stay as they are: Night Audit makes them. */
export function redactEntry(entry: LedgerEntry, redact: (text: string) => string): LedgerEntry {
  if (entry.type === "queued" || entry.type === "retry" || entry.state === "started") return entry;
  if (entry.state === "retrying") return { ...entry, reason: redact(entry.reason) };
  if (entry.state === "parked") {
    const { reason, result } = entry;
    return { ...entry, reason: redact(reason), ...(result !== undefined && { result: redactValue(result, redact) }) };
  }
  return { ...entry, result: redactValue(entry.result, redact) };
}
