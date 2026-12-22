import { resolve } from "node:path";
import { systemClock, type Clock } from "../clock.ts";
import { findTirion } from "../git/executable.ts";
import { maskSecrets, spawnTirion, type TirionProcess } from "./process.ts";
import { describeTirionExit, parseTirionResult, type TirionExit, type TirionResult } from "./result.ts";

const MAX_CONNECTION_RETRIES = 3;
const MAX_TIMEOUT_RESUMES = 1;
const FIRST_BACKOFF_MS = 30_000;
const VORTEX_TIMEOUT_MS = 60_000;
const MAX_DETAIL_LENGTH = 2000;

export interface TirionRequest {
  /** The checkout Tirion works in. */
  cwd: string;
  /** Sent again when a session is resumed, so it must make sense the second time too. */
  promptFile: string;
  /** Limit of each attempt. There are at most five: the first, three after lost connections, one after a timeout. */
  timeoutSec: number;
  resumeSessionId?: string | undefined;
  /** Limit of each attempt. */
  maxModelRequests?: number | undefined;
  /** Without it, the model saved in Tirion's own settings counts. */
  model?: string | undefined;
}

export interface TirionOptions {
  executable?: string;
  clock?: Clock;
  env?: NodeJS.ProcessEnv;
  /** Added to Tirion's own time limit, so that it can still write its result. */
  graceMs?: number;
}

/** `unverified`: Tirion ended its turn, and only a check that it chose itself still failed. */
export type TirionParkReason = "permission_fail" | "budget_cap" | "unverified" | "invalid-output" | Exclude<TirionExit, "ok">;

export type TirionRun = {
  /** To continue the conversation. Undefined when Tirion failed before it had a session. */
  sessionId: string | undefined;
  finalText: string;
  /** How often Tirion was started, for the budget. */
  attempts: number;
  /** Whether Tirion could use SonarQube Vortex. The run goes on without it. */
  vortexReady: boolean;
} & ({ status: "done" } | { status: "parked"; reason: TirionParkReason; detail: string });

interface Attempt {
  exit: TirionExit;
  result: TirionResult | undefined;
  sessionId: string | undefined;
  stderr: string;
}

function buildArgs(request: TirionRequest, sessionId: string | undefined): string[] {
  const args = [
    "--prompt", `@${resolve(request.promptFile)}`,
    "--mode", "build",
    "--format", "result-json",
    "--prompt-permission-mode", "fail-on-ask",
    "--timeout", String(request.timeoutSec),
  ];
  if (request.maxModelRequests !== undefined) args.push("--max-model-requests", String(request.maxModelRequests));
  // Also for a resumed session.
  if (request.model !== undefined) args.push("--build-base-model", request.model);
  // The worktree of the session may be gone or another one. Tirion may then answer with a new session.
  if (sessionId !== undefined) args.push("--resume", sessionId, "--folder-gone", "here", "--force-cross-workspace");
  return args;
}

function tryParse(stdout: string): TirionResult | undefined {
  try {
    return parseTirionResult(stdout);
  } catch {
    return undefined;
  }
}

function readAttempt({ exitCode, stdout, stderr }: TirionProcess): Attempt {
  const result = tryParse(stdout);
  // Tirion prints the session at startup, so it is known even when there is no result.
  const printed = /^tirion: session (sess_\w+)/m.exec(stderr)?.[1];
  return { exit: describeTirionExit(exitCode), result, sessionId: result?.sessionId || printed, stderr };
}

function parkReason({ exit, result }: Attempt): TirionParkReason {
  // Success that cannot be read is not trusted.
  if (exit === "ok") return "invalid-output";
  if (exit !== "failed" || result === undefined) return exit;
  if (result.classification === "permission_fail") return "permission_fail";
  // Reaching --max-model-requests is classified as `incomplete`.
  if (result.classification === "budget_cap" || result.reason === "step_limit") return "budget_cap";
  if (result.outcome === "incomplete" && result.reason === "recovery_exhausted") return "unverified";
  return "failed";
}

function describeFailure({ result, stderr }: Attempt): string {
  if (result === undefined) return stderr.trim() || "Tirion wrote no result";
  return result.error || [result.outcome, result.reason].filter((part) => part !== "").join(": ");
}

/** Repeats an attempt after a lost connection or a timeout, in the same session. */
async function runAttempts(
  start: (sessionId: string | undefined) => Promise<Attempt>,
  firstSessionId: string | undefined,
  clock: Clock,
): Promise<{ last: Attempt; sessionId: string | undefined; attempts: number }> {
  let sessionId = firstSessionId;
  let connectionRetries = 0;
  let timeoutResumes = 0;
  for (;;) {
    const last = await start(sessionId);
    sessionId = last.sessionId ?? sessionId;
    if (last.exit === "connection-lost" && connectionRetries < MAX_CONNECTION_RETRIES) {
      await clock.sleep(FIRST_BACKOFF_MS * 2 ** connectionRetries);
      connectionRetries += 1;
    } else if (last.exit === "timeout" && timeoutResumes < MAX_TIMEOUT_RESUMES) {
      timeoutResumes += 1;
    } else {
      return { last, sessionId, attempts: 1 + connectionRetries + timeoutResumes };
    }
  }
}

/**
 * Gives Tirion one job and waits for it, without ever asking a person. A job that does not
 * finish is returned as parked, with the reason.
 */
export async function runTirion(request: TirionRequest, options: TirionOptions = {}): Promise<TirionRun> {
  const { executable = findTirion(), clock = systemClock, env = process.env, graceMs = 30_000 } = options;
  const cwd = resolve(request.cwd);
  const vortex = await spawnTirion(executable, ["vortex", "status"], { cwd, timeoutMs: VORTEX_TIMEOUT_MS, env });
  const timeoutMs = request.timeoutSec * 1000 + graceMs;
  const { last, sessionId, attempts } = await runAttempts(
    async (session) => readAttempt(await spawnTirion(executable, buildArgs(request, session), { cwd, timeoutMs, env })),
    request.resumeSessionId,
    clock,
  );
  const common = {
    sessionId,
    finalText: maskSecrets(last.result?.finalText ?? "", env),
    attempts,
    vortexReady: vortex.exitCode === 0,
  };
  if (last.exit === "ok" && last.result !== undefined) return { ...common, status: "done" };
  const detail = maskSecrets(describeFailure(last), env).slice(-MAX_DETAIL_LENGTH);
  return { ...common, status: "parked", reason: parkReason(last), detail };
}
