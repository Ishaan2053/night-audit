import { execFile } from "node:child_process";
import { findGit } from "./executable.ts";

const MAX_OUTPUT_BYTES = 256 * 1024 * 1024;

export interface CommandOptions {
  /** Shown in errors instead of the arguments, which can be long. */
  label: string;
  timeoutMs: number;
  cwd?: string;
  /** Added to the environment of this process; undefined removes a variable. */
  env?: NodeJS.ProcessEnv;
  /** Standard input. Empty by default. */
  input?: string;
}

export class CommandError extends Error {
  override readonly name = "CommandError";
  readonly label: string;
  readonly stderr: string;
  /** Not part of the message. Some tools report their errors here. */
  readonly stdout: string;
  /** Stopped because it reached its time limit. */
  readonly timedOut: boolean;

  constructor(label: string, problem: string, stderr: string, stdout = "", timedOut = false) {
    super(stderr === "" ? `${label} ${problem}` : `${label} ${problem}: ${stderr}`);
    this.label = label;
    this.timedOut = timedOut;
    this.stderr = stderr;
    this.stdout = stdout;
  }
}

/** Removes credentials from URLs: git prints remote URLs in its errors. */
function redactUrls(text: string): string {
  return text.replace(/:\/\/[^/@\s]+@/g, "://***@");
}

/** Runs a program without a shell and returns its standard output. */
export function runCommand(file: string, args: readonly string[], options: CommandOptions): Promise<string> {
  const { label, timeoutMs, cwd, env, input } = options;
  return new Promise((resolve, reject) => {
    const child = execFile(
      file,
      args,
      { cwd, env: { ...process.env, ...env }, encoding: "utf8", maxBuffer: MAX_OUTPUT_BYTES, timeout: timeoutMs },
      (error, stdout, stderr) => {
        if (error === null) {
          resolve(stdout);
          return;
        }
        const timedOut = error.killed === true && error.code !== "ERR_CHILD_PROCESS_STDIO_MAXBUFFER";
        const problem = timedOut
          ? `timed out after ${String(timeoutMs)} ms`
          : `failed (${String(error.code ?? error.signal)})`;
        reject(new CommandError(label, problem, redactUrls(stderr.trim()), redactUrls(stdout.trim()), timedOut));
      },
    );
    // A program that ends without reading its input is judged by its exit code.
    child.stdin?.on("error", () => undefined);
    child.stdin?.end(input);
  });
}

/** git in one repository or worktree. */
export interface Git {
  readonly dir: string;
  run(args: readonly string[]): Promise<string>;
}

const GIT_ENV: NodeJS.ProcessEnv = {
  GIT_TERMINAL_PROMPT: "0",
  LC_ALL: "C",
  // Set when running inside a git hook; they would point git at another repository.
  GIT_DIR: undefined,
  GIT_WORK_TREE: undefined,
  GIT_INDEX_FILE: undefined,
};

export function openGit(dir: string, timeoutMs = 120_000): Git {
  const file = findGit();
  return {
    dir,
    run: (args) => {
      // `-c <setting>` can come before the subcommand.
      const subcommand = args[args[0] === "-c" ? 2 : 0] ?? "";
      return runCommand(file, args, { label: `git ${subcommand}`, timeoutMs, cwd: dir, env: GIT_ENV });
    },
  };
}
