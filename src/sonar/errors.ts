export type SonarErrorKind =
  | "unauthorized"
  | "forbidden"
  | "not-found"
  | "rate-limited"
  /** No answer, or a server error. */
  | "unavailable"
  /** The request was refused for another reason. */
  | "rejected"
  | "invalid-response"
  | "too-many-issues"
  /** SonarQube has no analysis of the pull request or branch. */
  | "not-analysed"
  /** The analysis did not appear in time. */
  | "timeout";

export class SonarError extends Error {
  override readonly name = "SonarError";
  readonly kind: SonarErrorKind;
  /** How long the server asked to wait before the next request. */
  readonly retryAfterMs: number;

  constructor(kind: SonarErrorKind, message: string, options: { retryAfterMs?: number; cause?: unknown } = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.kind = kind;
    this.retryAfterMs = options.retryAfterMs ?? 0;
  }
}

/** Whether the same request can succeed later. */
export function isTemporary(error: unknown): error is SonarError {
  return error instanceof SonarError && (error.kind === "rate-limited" || error.kind === "unavailable");
}
