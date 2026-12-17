import { spawn } from "node:child_process";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import type { LedgerView } from "../../src/ledger/view.ts";

/** The end-to-end tests use real services, so they only run when asked for. See docs/ACCEPTANCE.md. */
export const isLive = process.env["NIGHTAUDIT_LIVE"] === "1";

const CLI = fileURLToPath(new URL("../../src/cli/index.ts", import.meta.url));

/** Starts a program and shows its output. Returns the exit code, or null when the time ran out. */
export async function start(program: string, args: readonly string[], cwd: string, timeoutMs: number): Promise<number | null> {
  const child = spawn(program, args, { cwd, stdio: ["ignore", "inherit", "inherit"], timeout: timeoutMs });
  await once(child, "exit");
  return child.exitCode;
}

/** The commit on `main` that the new tests for this commit were merged as. */
export function mergeCommitOf(ledger: LedgerView, sha: string): string {
  const effect = ledger.effectStatus(`${sha}:mutator:merge`);
  if (effect.state !== "done") throw new Error(`the merge is ${effect.state}`);
  return (effect.result as { mergeCommit: string }).mergeCommit;
}

/** Runs `nightaudit` as a user does, in its own process. */
export function nightaudit(args: readonly string[], cwd: string, timeoutMs: number): Promise<number | null> {
  return start(process.execPath, [CLI, ...args], cwd, timeoutMs);
}
