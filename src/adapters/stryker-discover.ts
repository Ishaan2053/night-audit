import { spawn } from "node:child_process";
import type { PlannedMutant } from "./budget.ts";
import { asArray, asRecord, type JsonRecord } from "./json.ts";

const HEADER_END = "\r\n\r\n";
const DISCOVER_ID = 2;

function frame(id: number, method: string, params: JsonRecord): string {
  const body = JSON.stringify({ jsonrpc: "2.0", id, method, params });
  return `Content-Length: ${String(Buffer.byteLength(body))}${HEADER_END}${body}`;
}

/** Splits a stream into JSON-RPC messages, each after a `Content-Length` header. */
class MessageReader {
  #buffer = Buffer.alloc(0);

  push(chunk: Buffer): JsonRecord[] {
    this.#buffer = Buffer.concat([this.#buffer, chunk]);
    const messages: JsonRecord[] = [];
    for (let body = this.#next(); body !== undefined; body = this.#next()) messages.push(asRecord(JSON.parse(body)));
    return messages;
  }

  #next(): string | undefined {
    const headerEnd = this.#buffer.indexOf(HEADER_END);
    if (headerEnd < 0) return undefined;
    const length = /Content-Length: (\d+)/i.exec(this.#buffer.toString("latin1", 0, headerEnd))?.[1];
    if (length === undefined) throw new Error("StrykerJS sent a message without a length");
    const start = headerEnd + HEADER_END.length;
    const end = start + Number(length);
    if (this.#buffer.length < end) return undefined;
    const body = this.#buffer.toString("utf8", start, end);
    this.#buffer = this.#buffer.subarray(end);
    return body;
  }
}

function parseDiscovered(result: unknown): PlannedMutant[] {
  return Object.entries(asRecord(asRecord(result)["files"])).flatMap(([file, value]) =>
    asArray(asRecord(value)["mutants"]).map((mutant) => {
      const location = asRecord(asRecord(mutant)["location"]);
      return {
        file,
        start: Number(asRecord(location["start"])["line"]),
        end: Number(asRecord(location["end"])["line"]),
      };
    }),
  );
}

export interface DiscoverOptions {
  /** Path of Stryker's command line script. */
  bin: string;
  /** Its `mutate` setting says where to look. */
  configFile: string;
  cwd: string;
  env: NodeJS.ProcessEnv;
  timeoutMs: number;
}

/**
 * Asks Stryker which mutants it would create, without running a test. This is the `discover`
 * request of the mutation server protocol, which editors use.
 */
export function discoverMutants({ bin, configFile, cwd, env, timeoutMs }: DiscoverOptions): Promise<PlannedMutant[]> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [bin, "serve", "stdio"], {
      cwd,
      env: { ...process.env, ...env },
      timeout: timeoutMs,
      // It has nothing to clean up, and it does not stop by itself.
      killSignal: "SIGKILL",
    });
    const reader = new MessageReader();
    let stderr = "";
    const fail = (problem: string): void => {
      reject(new Error(`StrykerJS could not list the mutants: ${problem}`));
      child.kill("SIGKILL");
    };
    const receive = (message: JsonRecord): void => {
      if ("error" in message) {
        fail(String(asRecord(message["error"])["message"]));
      } else if (message["id"] === DISCOVER_ID) {
        resolve(parseDiscovered(message["result"]));
        child.kill("SIGKILL");
      }
    };
    child.stdout.on("data", (chunk: Buffer) => {
      try {
        reader.push(chunk).forEach(receive);
      } catch (error) {
        fail(String(error));
      }
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr = (stderr + chunk.toString()).slice(-2000);
    });
    child.on("error", (error) => {
      fail(error.message);
    });
    // After an answer this changes nothing: the promise is settled.
    child.on("close", (code, signal) => {
      fail(`it stopped (${String(code ?? signal)}) ${stderr.trim()}`);
    });
    // Writing fails when the process is already gone; `close` reports that.
    child.stdin.on("error", () => undefined);
    child.stdin.write(frame(1, "configure", { configFilePath: configFile }));
    child.stdin.write(frame(DISCOVER_ID, "discover", {}));
  });
}
