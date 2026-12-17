import { asArray, asRecord, asText, type JsonRecord } from "../adapters/json.ts";
import type { Clock } from "../clock.ts";
import { isTemporary, SonarError, type SonarErrorKind } from "./errors.ts";

// SonarQube Cloud asks clients to wait a few minutes after a 429.
const RETRY_DELAYS_MS = [15_000, 30_000, 60_000, 120_000];
const MAX_RETRY_AFTER_MS = 300_000;

export type Params = Readonly<Record<string, string>>;

export interface SonarApiOptions {
  /** The value of `SONAR_TOKEN`. */
  token: string | undefined;
  clock: Clock;
  /** Ends in `/api`. */
  baseUrl: string;
  requestTimeoutMs: number;
}

const STATUS_ERRORS: Readonly<Record<number, readonly [SonarErrorKind, string]>> = {
  401: ["unauthorized", "SonarQube rejected SONAR_TOKEN; it is wrong, expired or revoked"],
  403: ["forbidden", "SONAR_TOKEN has no permission for this; its user needs 'Browse' on the project"],
  404: ["not-found", "not found"],
  429: ["rate-limited", "SonarQube's rate limit was reached"],
};

/** Reads `Retry-After`, which is a number of seconds or a date. */
function retryAfter(header: string | null, now: Date): number {
  if (header === null) return 0;
  const ms = /^\d+$/.test(header) ? Number(header) * 1000 : Date.parse(header) - now.getTime();
  return Number.isNaN(ms) ? 0 : Math.min(Math.max(ms, 0), MAX_RETRY_AFTER_MS);
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** The reasons in an error reply: `{"errors":[{"msg":"..."}]}`. Empty for anything else. */
function serverMessage(body: string): string {
  const errors = asArray(asRecord(parseJson(body))["errors"]);
  return errors.map((error) => asText(asRecord(error)["msg"])).filter(Boolean).join("; ");
}

/** Why `fetch` failed. Its own message only says "fetch failed". */
function networkReason(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  const code = asText(asRecord(error.cause)["code"]);
  return code === "" ? error.message : code;
}

/** Returns the token when it can be sent as a header. `Headers` would repeat an invalid one in its error. */
export function usableToken(token: string | undefined): string {
  if (token === undefined) throw new SonarError("unauthorized", "SONAR_TOKEN is not set");
  if (!/^[\w.~+/=-]+$/.test(token)) {
    throw new SonarError("unauthorized", "SONAR_TOKEN contains characters that no token has");
  }
  return token;
}

/** Read-only access to the SonarQube Web API. Errors never contain the token. */
export class SonarApi {
  readonly #options: SonarApiOptions;
  readonly #headers: Readonly<Record<string, string>>;

  constructor(options: SonarApiOptions) {
    const token = usableToken(options.token);
    this.#options = options;
    this.#headers = { Authorization: `Bearer ${token}`, Accept: "application/json" };
  }

  /** Waits and tries again on rate limits, server errors and lost connections. */
  async get(path: string, params: Params): Promise<JsonRecord> {
    for (const delay of RETRY_DELAYS_MS) {
      try {
        return await this.getOnce(path, params);
      } catch (error) {
        if (!isTemporary(error)) throw error;
        await this.#options.clock.sleep(Math.max(delay, error.retryAfterMs));
      }
    }
    return this.getOnce(path, params);
  }

  async getOnce(path: string, params: Params): Promise<JsonRecord> {
    const { response, body } = await this.#fetch(path, params);
    if (!response.ok) throw this.#statusError(path, response, body);
    const json = parseJson(body);
    if (json === undefined) throw new SonarError("invalid-response", `${path}: the reply is not JSON`);
    return asRecord(json);
  }

  async #fetch(path: string, params: Params): Promise<{ response: Response; body: string }> {
    const { baseUrl, requestTimeoutMs } = this.#options;
    const url = `${baseUrl}/${path}?${new URLSearchParams(params).toString()}`;
    try {
      const signal = AbortSignal.timeout(requestTimeoutMs);
      const response = await fetch(url, { headers: this.#headers, redirect: "error", signal });
      return { response, body: await response.text() };
    } catch (error) {
      throw new SonarError("unavailable", `${path}: no answer from SonarQube (${networkReason(error)})`, {
        cause: error,
      });
    }
  }

  #statusError(path: string, response: Response, body: string): SonarError {
    const { status, headers } = response;
    const fallback: readonly [SonarErrorKind, string] =
      status >= 500 ? ["unavailable", "SonarQube has a problem"] : ["rejected", "SonarQube refused the request"];
    const [kind, problem] = STATUS_ERRORS[status] ?? fallback;
    const detail = serverMessage(body);
    const message = `${path}: ${problem} (HTTP ${String(status)})${detail === "" ? "" : `: ${detail}`}`;
    return new SonarError(kind, message, {
      retryAfterMs: retryAfter(headers.get("retry-after"), this.#options.clock.now()),
    });
  }
}
