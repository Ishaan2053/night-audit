import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export interface FakeReply {
  exit: number;
  /** Written to standard output: text as it is, anything else as JSON. */
  result?: unknown;
  stderr?: string;
  /** Never exits by itself. */
  hang?: boolean;
}

interface FakeCall {
  args: string[];
  cwd: string;
  env: Record<string, string>;
  stdin: string;
}

// Its settings are in files next to it, because it gets almost no environment.
const PROGRAM = `#!${process.execPath}
const fs = require("node:fs");
const path = require("node:path");
const file = (name) => path.join(__dirname, name);
const args = process.argv.slice(2);
const call = { args, cwd: process.cwd(), env: process.env, stdin: fs.readFileSync(0, "utf8") };
fs.appendFileSync(file("calls.jsonl"), JSON.stringify(call) + "\\n");
const read = (name) => JSON.parse(fs.readFileSync(file(name), "utf8"));
let reply;
if (args[0] === "doctor") {
  reply = read("doctor.json");
} else {
  const replies = read("replies.json");
  reply = replies.vortex;
  if (args[0] !== "vortex") {
    reply = replies.runs.shift();
    fs.writeFileSync(file("replies.json"), JSON.stringify(replies));
  }
}
if (reply.stderr) fs.writeSync(2, reply.stderr);
if (reply.result !== undefined) fs.writeSync(1, typeof reply.result === "string" ? reply.result : JSON.stringify(reply.result));
if (reply.hang) setInterval(() => {}, 1000);
else process.exitCode = reply.exit;
`;

/** A real executable that records its calls and gives prepared replies. */
export class FakeTirion {
  readonly #dir = mkdtempSync(join(realpathSync(tmpdir()), "fake-tirion-"));
  readonly executable = join(this.#dir, "tirion");
  readonly repo = join(this.#dir, "repo");
  readonly promptFile = join(this.#dir, "prompt.md");

  constructor() {
    mkdirSync(this.repo);
    writeFileSync(this.promptFile, "Do the job.\n");
    writeFileSync(this.executable, PROGRAM, { mode: 0o755 });
  }

  reply(runs: readonly FakeReply[], vortex: FakeReply = { exit: 1 }): void {
    writeFileSync(join(this.#dir, "replies.json"), JSON.stringify({ runs, vortex }));
  }

  /** What `tirion doctor` answers, every time it is called. */
  replyDoctor(reply: FakeReply): void {
    writeFileSync(join(this.#dir, "doctor.json"), JSON.stringify(reply));
  }

  get calls(): FakeCall[] {
    const log = join(this.#dir, "calls.jsonl");
    if (!existsSync(log)) return [];
    return readFileSync(log, "utf8").trim().split("\n").map((line) => JSON.parse(line) as FakeCall);
  }

  /** The calls that gave Tirion a prompt. */
  get runs(): FakeCall[] {
    return this.calls.filter(({ args }) => args[0] !== "vortex" && args[0] !== "doctor");
  }

  remove(): void {
    rmSync(this.#dir, { recursive: true, force: true });
  }
}
