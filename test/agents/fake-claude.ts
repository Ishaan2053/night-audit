import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export interface FakeReply {
  exit?: number;
  /** Written to standard output: text as it is, anything else as JSON. */
  result?: unknown;
  stderr?: string;
  /** Never exits by itself. */
  hang?: boolean;
}

interface FakeCall {
  args: string[];
  cwd: string;
  /** What was in that directory. */
  files: string[];
  env: Record<string, string>;
  stdin: string;
}

// Its settings are in files next to it, because it gets almost no environment.
const PROGRAM = `#!${process.execPath}
const fs = require("node:fs");
const path = require("node:path");
const file = (name) => path.join(__dirname, name);
const call = {
  args: process.argv.slice(2), cwd: process.cwd(), files: fs.readdirSync("."), env: process.env, stdin: fs.readFileSync(0, "utf8"),
};
fs.appendFileSync(file("calls.jsonl"), JSON.stringify(call) + "\\n");
const replies = JSON.parse(fs.readFileSync(file("replies.json"), "utf8"));
const reply = replies.shift();
fs.writeFileSync(file("replies.json"), JSON.stringify(replies));
if (reply.stderr) fs.writeSync(2, reply.stderr);
if (reply.result !== undefined) fs.writeSync(1, typeof reply.result === "string" ? reply.result : JSON.stringify(reply.result));
if (reply.hang) setInterval(() => {}, 1000);
else process.exitCode = reply.exit ?? 0;
`;

const USAGE = { input_tokens: 3, cache_creation_input_tokens: 20, cache_read_input_tokens: 100, output_tokens: 7 };

/** The tokens of each answer below. */
export const TOKENS = 130;

/** A successful answer. */
export function success(fields: Record<string, unknown>): FakeReply {
  return { result: { type: "result", subtype: "success", is_error: false, result: "", usage: USAGE, ...fields } };
}

/** A real executable that records its calls and gives prepared replies. */
export class FakeClaude {
  readonly #dir = mkdtempSync(join(realpathSync(tmpdir()), "fake-claude-"));
  readonly executable = join(this.#dir, "claude");

  constructor() {
    writeFileSync(this.executable, PROGRAM, { mode: 0o755 });
  }

  reply(...replies: readonly FakeReply[]): void {
    writeFileSync(join(this.#dir, "replies.json"), JSON.stringify(replies));
  }

  get calls(): FakeCall[] {
    const log = join(this.#dir, "calls.jsonl");
    if (!existsSync(log)) return [];
    return readFileSync(log, "utf8").trim().split("\n").map((line) => JSON.parse(line) as FakeCall);
  }

  remove(): void {
    rmSync(this.#dir, { recursive: true, force: true });
  }
}
