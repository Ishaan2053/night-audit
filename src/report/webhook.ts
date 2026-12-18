import type { Clock } from "../clock.ts";
import { withRetry } from "../retry.ts";
import type { SlackMessage } from "./slack.ts";

const TIMEOUT_MS = 15_000;

/** No connection was made, so Slack cannot have received anything. */
const NOT_SENT = new Set(["ENOTFOUND", "EAI_AGAIN", "ECONNREFUSED", "ENETUNREACH", "EHOSTUNREACH"]);

/**
 * `posted: false` is certain. When that is not known, posting throws an ordinary error instead.
 * `uncertain` marks a try that was interrupted earlier and is settled without sending again.
 */
export type SlackResult = { posted: true; uncertain?: boolean } | { posted: false; problem: string };

class NotPostedError extends Error {
  override readonly name = "NotPostedError";
  readonly temporary: boolean;
  /** The HTTP status of Slack's answer, 0 without one. */
  readonly status: number;

  constructor(problem: string, temporary: boolean, status = 0) {
    super(problem);
    this.temporary = temporary;
    this.status = status;
  }
}

function errorCode(error: unknown): string {
  const cause = error instanceof Error ? error.cause : undefined;
  return cause instanceof Error && "code" in cause ? String(cause.code) : "";
}

// No message contains the webhook: whoever has it can post.
async function post(webhook: string, payload: Payload, send: typeof fetch): Promise<void> {
  let response: Response;
  try {
    response = await send(webhook, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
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
  throw new NotPostedError(problem, response.status === 429, response.status);
}

type Payload = { text: string; blocks?: SlackMessage["blocks"] };

/**
 * Sends the blocks, and the text alone once when Slack refuses them with a 400: a certain refusal, so nothing was
 * posted. Every later try, such as after a 429, sends the text alone too.
 */
function poster(webhook: string, { text, blocks }: SlackMessage, send: typeof fetch, log: (line: string) => void) {
  let payload: Payload = { text, blocks };
  return async (): Promise<void> => {
    try {
      await post(webhook, payload, send);
    } catch (error) {
      if (!(error instanceof NotPostedError) || error.status !== 400 || payload.blocks === undefined) throw error;
      log(`${error.message} to the blocks; sending the text alone`);
      payload = { text };
      await post(webhook, payload, send);
    }
  };
}

/** Posts a message to an incoming webhook, with retries only when it was certainly not posted. */
export async function postToSlack(
  webhook: string,
  message: SlackMessage,
  { clock, log, send = fetch }: { clock: Clock; log: (line: string) => void; send?: typeof fetch | undefined },
): Promise<SlackResult> {
  if (!URL.canParse(webhook) || new URL(webhook).protocol !== "https:") {
    return { posted: false, problem: "the Slack webhook is not an https URL" };
  }
  const isTemporary = (error: unknown): boolean => error instanceof NotPostedError && error.temporary;
  try {
    await withRetry(poster(webhook, message, send, log), { clock, log, isTemporary });
    return { posted: true };
  } catch (error) {
    if (error instanceof NotPostedError) return { posted: false, problem: error.message };
    throw error;
  }
}
