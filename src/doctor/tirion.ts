import { asArray, asRecord, asText } from "../adapters/json.ts";
import { findTirion } from "../git/executable.ts";
import { createRedactor } from "../report/redact.ts";
import { maskSecrets, spawnTirion } from "../tirion/process.ts";
import type { Check, CheckResult } from "./checks.ts";

export interface TirionCheckOptions {
  /** Absolute path of Tirion. */
  executable: string;
  cwd: string;
  env: NodeJS.ProcessEnv;
  /** Adds `--probe`: a small request to the model and a start of the enabled MCP servers. Uses the plan. */
  probe: boolean;
  /** How long Tirion may take; 25 s, or 115 s with `--probe`, when not given. */
  timeoutMs?: number;
}

const ARGS = ["doctor", "--json", "--only", "provider", "--no-repo-profile", "--no-update-check"];
const TIMEOUT_MS = 25_000;
const PROBE_TIMEOUT_MS = 115_000;
/** The check itself has a little more time than Tirion, so that Tirion's limit is what stops it. */
const CHECK_MARGIN_MS = 5_000;
const MAX_DETAIL_LENGTH = 300;
const OK_STATUSES = new Set(["ok", "pass", "passed"]);
const WARN_STATUSES = new Set(["warn", "warning", "skip", "skipped"]);
const LOGIN_FIX = "run 'tirion' in a terminal and sign in to the provider, then try again";

interface ProviderCheck {
  name: string;
  status: string;
  detail: string;
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** The checks of `doctor.report`, or undefined when the reply is something else. */
export function parseDoctorReport(stdout: string): ProviderCheck[] | undefined {
  const reply = asRecord(parseJson(stdout.trim()));
  if (reply["command"] !== "doctor.report") return undefined;
  const checks = asRecord(reply["data"])["checks"];
  if (!Array.isArray(checks)) return undefined;
  return asArray(checks).map((item) => {
    const check = asRecord(item);
    return { name: asText(check["name"]), status: asText(check["status"]), detail: asText(check["detail"]) };
  });
}

function describe({ name, status, detail }: ProviderCheck): string {
  return detail === "" ? `${name} ${status}` : `${name} ${status}: ${detail}`;
}

function shorten(text: string): string {
  const line = text.replaceAll(/\s+/g, " ").trim();
  return line.length > MAX_DETAIL_LENGTH ? `${line.slice(0, MAX_DETAIL_LENGTH)}...` : line;
}

function judge(exitCode: number, checks: ProviderCheck[] | undefined, stderr: string): CheckResult {
  const failed = checks?.filter(({ status }) => !OK_STATUSES.has(status) && !WARN_STATUSES.has(status)) ?? [];
  if (failed.length > 0) return { status: "fail", detail: failed.map(describe).join("; "), fix: LOGIN_FIX };
  if (exitCode !== 0) {
    const reason = shorten(stderr) || "no reason given";
    return { status: "fail", detail: `'tirion doctor' exited with ${String(exitCode)}: ${reason}`, fix: LOGIN_FIX };
  }
  if (checks === undefined) {
    return { status: "warn", detail: "'tirion doctor --json' did not reply with a doctor report", fix: "update Tirion" };
  }
  if (checks.length === 0) return { status: "warn", detail: "Tirion reported no provider check", fix: LOGIN_FIX };
  const warned = checks.filter(({ status }) => WARN_STATUSES.has(status));
  const detail = checks.map(describe).join("; ");
  return warned.length > 0 ? { status: "warn", detail, fix: LOGIN_FIX } : { status: "ok", detail };
}

/** Asks Tirion whether its provider works. Tirion gets no GitHub, SonarQube or Slack secret. */
export async function checkTirion(options: TirionCheckOptions): Promise<CheckResult> {
  const { executable, cwd, env, probe } = options;
  const timeoutMs = options.timeoutMs ?? (probe ? PROBE_TIMEOUT_MS : TIMEOUT_MS);
  const args = probe ? [...ARGS, "--probe"] : ARGS;
  const { exitCode, stdout, stderr } = await spawnTirion(executable, args, { cwd, env, timeoutMs });
  const result = judge(exitCode, parseDoctorReport(stdout), stderr);
  const redact = createRedactor();
  const detail = redact(maskSecrets(result.detail, env));
  return { ...result, detail: probe ? `${detail} (probed)` : `${detail}; not probed` };
}

export function tirionCheck(options: TirionCheckOptions): Check {
  const limit = options.timeoutMs ?? (options.probe ? PROBE_TIMEOUT_MS : TIMEOUT_MS);
  return { name: "Tirion provider", timeoutMs: limit + CHECK_MARGIN_MS, run: () => checkTirion(options) };
}

/** Where Tirion is, or undefined when it is missing: the local `tirion` check reports that. */
export function systemTirion(): string | undefined {
  try {
    return findTirion();
  } catch {
    return undefined;
  }
}
