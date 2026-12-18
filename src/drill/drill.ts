import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { join } from "node:path";
import { systemClock } from "../clock.ts";
import { pullsFromBranch, type Gh, type PullRequest } from "../git/github.ts";
import type { LedgerEntry } from "../ledger/entries.ts";
import { LEDGER_FILE } from "../ledger/ledger.ts";
import { readLedger, type LedgerView } from "../ledger/view.ts";
import { branchFor } from "../pipeline/checkout.ts";
import { checkDrill, type Check } from "./checks.ts";

const POLL_MS = 100;
const SOURCES = ["mutator", "analyst", "fuzzer"];

export interface DrillTarget {
  /** The audited repository. */
  dir: string;
  /** `owner/name` */
  repo: string;
  gh: Gh;
  /** Arguments for Node that start a run. */
  runArgs: readonly string[];
  /** How long the Fixer must have worked before the kill. */
  killAfterMs: number;
  /** Limit for each of the two runs. */
  timeoutMs: number;
  /** Where the output of the runs goes. */
  stdio: "inherit" | "ignore";
  log: (line: string) => void;
}

function start({ dir, runArgs, timeoutMs, stdio }: DrillTarget): ChildProcess {
  const out = stdio === "ignore" ? "ignore" : "inherit";
  return spawn(process.execPath, runArgs, { cwd: dir, stdio: ["ignore", out, out], timeout: timeoutMs, killSignal: "SIGKILL" });
}

async function exitOf(child: ChildProcess): Promise<number | null> {
  if (child.exitCode === null && child.signalCode === null) await once(child, "exit");
  return child.exitCode;
}

/** The key of a Fixer step that this drill started and that has been running for long enough. */
function busyFixer(entries: readonly LedgerEntry[], since: number, minAgeMs: number): string | undefined {
  const last = entries.slice(since).findLast((entry) => entry.type === "step");
  if (last === undefined || last.state !== "started" || !last.key.endsWith(":fixer")) return undefined;
  return Date.now() - Date.parse(last.at) >= minAgeMs ? last.key : undefined;
}

/** Waits for the Fixer stage and kills the run in it, as `kill -9` does. Returns the key of the step. */
async function killInFixer(target: DrillTarget, child: ChildProcess, ledger: () => LedgerView, since: number): Promise<string> {
  for (;;) {
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error("the run ended before it could be killed: no commit was long enough in the Fixer stage");
    }
    const step = busyFixer(ledger().entries(), since, target.killAfterMs);
    if (step !== undefined) {
      child.kill("SIGKILL");
      await exitOf(child);
      return step;
    }
    await systemClock.sleep(POLL_MS);
  }
}

async function findPulls({ gh, repo }: DrillTarget, entries: readonly LedgerEntry[]): Promise<Map<string, PullRequest[]>> {
  const queued = new Set(entries.flatMap((entry) => (entry.type === "queued" ? [entry.sha] : [])));
  const worked = new Set(entries.flatMap((entry) => (entry.type === "step" ? [entry.key.split(":")[0] ?? ""] : [])));
  const pulls = new Map<string, PullRequest[]>();
  for (const sha of worked) {
    if (!queued.has(sha)) continue;
    for (const source of SOURCES) {
      const branch = branchFor(sha, source);
      pulls.set(branch, await pullsFromBranch(gh, repo, branch));
    }
  }
  return pulls;
}

/** Starts a run, kills it in the Fixer stage, starts it again, and checks what the ledger and GitHub have. */
export async function runDrill(target: DrillTarget): Promise<Check[]> {
  const { log } = target;
  const ledger = (): LedgerView => readLedger(join(target.dir, LEDGER_FILE));
  const since = ledger().entries().length;

  const first = start(target);
  log(`run 1 started (pid ${String(first.pid)})`);
  let step;
  try {
    step = await killInFixer(target, first, ledger, since);
  } finally {
    // Also when reading the ledger failed: no run may be left behind.
    first.kill("SIGKILL");
  }
  const killed = ledger().entries();
  log(`kill -9 ${String(first.pid)} during ${step.slice(0, 7)} fixer`);

  const second = start(target);
  log(`run 2 started (pid ${String(second.pid)})`);
  const exitCode = await exitOf(second);
  const after = ledger();
  const finished = after.entries();
  const pulls = await findPulls(target, finished);
  return checkDrill({ killed, finished, step, exitCode, queue: after.queue(), pulls });
}
