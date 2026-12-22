import { CommandError } from "../git/command.ts";
import { RemoteError } from "../git/remote.ts";
import type { FailureCause, JsonValue } from "../ledger/entries.ts";
import { SonarError } from "../sonar/errors.ts";
import type { TirionRun } from "../tirion/run.ts";
import { NETWORK_PROBLEM } from "./remote-retry.ts";

export type Failure = {
  cause: FailureCause;
  /** Trying again within minutes can help. */
  retry: boolean;
};

/** The only error that carries a cause or a result to the ledger. */
export class StepFailure extends Error {
  override readonly name = "StepFailure";
  readonly failure: Failure;
  /** What the step found out before it failed. */
  readonly result?: JsonValue | undefined;

  constructor(message: string, failure: Failure, options: { result?: JsonValue | undefined; cause?: unknown } = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.failure = failure;
    this.result = options.result;
  }
}

/** Ends a step without a result or a failure. The ledger gets no entry, so the next run starts the step again. */
export class StepLeftOpen extends Error {
  override readonly name = "StepLeftOpen";
}

const MAX_REASON_LENGTH = 2000;

/** The text of an error, short enough for the ledger. */
export function describeError(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).slice(0, MAX_REASON_LENGTH);
}

const TEMPORARY: Failure = { cause: "machine", retry: true };
const NEEDS_REPAIR: Failure = { cause: "machine", retry: false };
const COMMIT: Failure = { cause: "commit", retry: false };

/** Disk, memory or file handles ran out, or the system killed the program. */
const SYSTEM_PROBLEM =
  /\b(?:EXDEV|ENOSPC|ENOMEM|EMFILE)\b|Invalid cross-device link|No space left on device|failed \(SIGKILL\)/;
/** The message of `src/git/executable.ts`. */
const MISSING_PROGRAM = /^[\w.-]+ not found in \//;
const REJECTED_PUSH = /\[(?:remote )?rejected\]/;
/** Not every HTTP 403: GitHub also uses it for rate limits. */
const SIGN_IN_PROBLEM = new RegExp(
  [
    // git
    "Authentication failed",
    "could not read (?:Username|Password)",
    "Invalid username or (?:password|token)",
    String.raw`Permission denied \(publickey`,
    String.raw`Permission to \S+ denied`,
    "requested URL returned error: 40[13]",
    // gh
    "HTTP 401",
    "Bad credentials",
    "gh auth login",
    "Resource not accessible by",
  ].join("|"),
  "i",
);

const REMOTE_TOOL = /^(?:git|gh)(?: |$)/;
const INSTALL = /^(?:npm|pnpm|yarn|pip install|python -m venv)(?: |$)/;
/** The dependencies that the commit asks for cannot be installed. */
const WRONG_DEPENDENCIES =
  /ERR_PNPM_OUTDATED_LOCKFILE|\b(?:EUSAGE|ERESOLVE|ETARGET)\b|No matching version|requires a different Python/;

function classifySonar({ kind }: SonarError): Failure {
  switch (kind) {
    case "unavailable":
    case "rate-limited":
      return TEMPORARY;
    // A timeout comes after a long wait, `budgets.ciWaitMinutes`.
    case "timeout":
    case "unauthorized":
    case "forbidden":
      return NEEDS_REPAIR;
    default:
      return COMMIT;
  }
}

/** Answers of a remote that waiting does not change. */
function classifyRefusal(message: string): Failure | undefined {
  if (REJECTED_PUSH.test(message)) return COMMIT;
  return SIGN_IN_PROBLEM.test(message) ? NEEDS_REPAIR : undefined;
}

function classifyInstall({ message, stdout, timedOut }: CommandError): Failure {
  // pnpm prints its errors to standard output.
  const text = `${message}\n${stdout}`;
  if (timedOut || SYSTEM_PROBLEM.test(text)) return TEMPORARY;
  return WRONG_DEPENDENCIES.test(text) ? COMMIT : TEMPORARY;
}

function classifyCommand(error: CommandError): Failure {
  const { label, message, timedOut } = error;
  if (INSTALL.test(label)) return classifyInstall(error);
  const isRemoteTool = REMOTE_TOOL.test(label);
  const refusal = isRemoteTool ? classifyRefusal(message) : undefined;
  if (refusal !== undefined) return refusal;
  if (SYSTEM_PROBLEM.test(message)) return TEMPORARY;
  // A test runner can time out, or print "connection", because of the commit.
  return isRemoteTool && (timedOut || NETWORK_PROBLEM.test(message)) ? TEMPORARY : COMMIT;
}

/** Undefined when the error itself says nothing, so that its cause decides. */
function classifyKnown(error: Error): Failure | undefined {
  if (error instanceof StepFailure) return error.failure;
  if (error instanceof SonarError) return classifySonar(error);
  if (error instanceof RemoteError) return classifyRefusal(error.message) ?? TEMPORARY;
  if (error instanceof CommandError) return classifyCommand(error);
  if (MISSING_PROGRAM.test(error.message)) return NEEDS_REPAIR;
  const code = "code" in error ? String(error.code) : "";
  return SYSTEM_PROBLEM.test(`${code} ${error.message}`) ? TEMPORARY : undefined;
}

/** One machine problem is enough, but all of them must be temporary for another try to help. */
function classifyMembers(errors: readonly unknown[], seen: Set<unknown>): Failure | undefined {
  const machine = errors.map((error) => classifyChain(error, seen)).filter(({ cause }) => cause === "machine");
  if (machine.length === 0) return undefined;
  return machine.every(({ retry }) => retry) ? TEMPORARY : NEEDS_REPAIR;
}

/** `seen` ends a chain of causes that leads back to itself. */
function classifyChain(error: unknown, seen: Set<unknown>): Failure {
  let current = error;
  while (current instanceof Error && !seen.has(current)) {
    seen.add(current);
    const members = current instanceof AggregateError ? classifyMembers(current.errors, seen) : undefined;
    const failure = members ?? classifyKnown(current);
    if (failure !== undefined) return failure;
    current = current.cause;
  }
  return COMMIT;
}

/**
 * Whether an error comes from the machine and its services or from the commit. The outermost error
 * that is known decides. Anything unknown counts as the commit's, so that nothing is repeated forever.
 */
export function classifyFailure(error: unknown): Failure {
  return classifyChain(error, new Set());
}

/** Rate limits and plan limits. Not the limits of Tirion itself, such as those for context and turns. */
export const REFUSAL = new RegExp(
  [
    String.raw`\b429\b`,
    "rate.?limit",
    "too many requests",
    "overloaded",
    "at capacity",
    "didn['’]t take the request",
    "(?<!disk )quota",
    "(?:session|weekly|opus|sonnet|plan(?:['’]s)?|usage|spend(?:ing)?) limit",
  ].join("|"),
  "i",
);

/** Whether the model provider refused for now. Tirion has no exit code for it, only its error text. */
export function isProviderBusy(run: TirionRun): boolean {
  return run.status === "parked" && run.reason === "failed" && REFUSAL.test(run.detail);
}

/** The words of `askTirion` when the provider refused for longer than `budgets.planWaitHours`. */
const PROVIDER_REFUSED = "the model provider has refused";

/** Whether the reason of a parked step says that the model provider refused. */
export function isRefusal(reason: string): boolean {
  return reason.includes(PROVIDER_REFUSED) || REFUSAL.test(reason);
}

/**
 * Undefined when the run is done or failed for a reason of its own. A lost connection is temporary:
 * a network outage of some minutes is over after the waits of the step. An interruption or a busy
 * provider is not tried again, because `runTirion` and `askTirion` have already waited.
 */
export function classifyTirion(run: TirionRun): Failure | undefined {
  if (run.status === "done") return undefined;
  if (run.reason === "connection-lost") return TEMPORARY;
  return run.reason === "interrupted" || isProviderBusy(run) ? NEEDS_REPAIR : undefined;
}
