import type { Clock } from "../clock.ts";
import { withRetry } from "../retry.ts";

const TIMEOUT_MS = 15_000;

/** No connection was made, so Slack cannot have received anything. */
const NOT_SENT = new Set(["ENOTFOUND", "EAI_AGAIN", "ECONNREFUSED", "ENETUNREACH", "EHOSTUNREACH"]);

/** `posted: false` is certain. When that is not known, posting throws an ordinary error instead. */
export type SlackResult = { posted: true } | { posted: false; problem: string };

class NotPostedError extends Error {
  override readonly name = "NotPostedError";
  readonly temporary: boolean;

  constructor(problem: string, temporary: boolean) {
    super(problem);
    this.temporary = temporary;
  }
}

function errorCode(error: unknown): string {
  const cause = error instanceof Error ? error.cause : undefined;
  return cause instanceof Error && "code" in cause ? String(cause.code) : "";
}

// No message contains the webhook: whoever has it can post.
async function post(webhook: string, text: string, send: typeof fetch): Promise<void> {
  let response: Response;
  try {
    response = await send(webhook, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text }),
      redirect: "manual",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (error) {
    const code = errorCode(error);
    if (NOT_SENT.has(code)) throw new NotPostedError(`Slack could not be reached (${code})`, true);
    throw new Error("the connection to Slack was lost, so the message may have been posted", { cause: error });
  }
  if (response.ok) return;
  const problem = `Slack answered with HTTP ${String(response.status)}`;
  if (response.status >= 500) throw new Error(`${problem}, so the message may have been posted`);
  throw new NotPostedError(problem, response.status === 429);
}

/** Posts a message to an incoming webhook, with retries only when it was certainly not posted. */
export async function postToSlack(
  webhook: string,
  text: string,
  { clock, log, send = fetch }: { clock: Clock; log: (line: string) => void; send?: typeof fetch | undefined },
): Promise<SlackResult> {
  if (!URL.canParse(webhook) || new URL(webhook).protocol !== "https:") {
    return { posted: false, problem: "the Slack webhook is not an https URL" };
  }
  const isTemporary = (error: unknown): boolean => error instanceof NotPostedError && error.temporary;
  try {
    await withRetry(() => post(webhook, text, send), { clock, log, isTemporary });
    return { posted: true };
  } catch (error) {
    if (error instanceof NotPostedError) return { posted: false, problem: error.message };
    throw error;
  }
}
