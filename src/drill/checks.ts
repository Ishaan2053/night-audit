import type { PullRequest } from "../git/github.ts";
import { stepRuns } from "../heartbeat/steps.ts";
import type { LedgerEntry } from "../ledger/entries.ts";
import { branchFor } from "../pipeline/checkout.ts";

export interface DrillEvidence {
  /** The ledger right after the kill. */
  killed: readonly LedgerEntry[];
  /** The ledger after the restarted run. */
  finished: readonly LedgerEntry[];
  /** The step that was running at the kill. */
  step: string;
  /** Exit code of the restarted run. */
  exitCode: number | null;
  /** Commits that are still in the queue. */
  queue: readonly string[];
  /** What GitHub has for each branch that Night Audit can have made. */
  pulls: ReadonlyMap<string, readonly PullRequest[]>;
}

export interface Check {
  name: string;
  passed: boolean;
  detail: string;
}

type KeyedEntry = Exclude<LedgerEntry, { type: "queued" | "retry" }>;

function keyed(entries: readonly LedgerEntry[], type: KeyedEntry["type"]): KeyedEntry[] {
  return entries.filter((entry): entry is KeyedEntry => entry.type === type);
}

function isFinish({ state }: KeyedEntry): boolean {
  return state === "done" || state === "parked";
}

/** Keys with an entry after the one that finished them. */
function repeated(entries: readonly KeyedEntry[]): string[] {
  const finished = new Set<string>();
  const again = new Set<string>();
  for (const entry of entries) {
    if (finished.has(entry.key)) again.add(entry.key);
    if (isFinish(entry)) finished.add(entry.key);
  }
  return [...again];
}

function wasKilledInside({ killed, step }: DrillEvidence): Check {
  const last = keyed(killed, "step").findLast(({ key }) => key === step);
  return { name: "Killed during the Fixer stage", passed: last?.state === "started", detail: `${step.slice(0, 7)} fixer was ${last?.state ?? "never started"}` };
}

function wasContinued({ finished, step, exitCode, queue }: DrillEvidence): Check {
  const last = keyed(finished, "step").findLast(({ key }) => key === step);
  const isDone = last !== undefined && isFinish(last);
  return {
    name: "The restarted run finished the work",
    passed: exitCode === 0 && isDone && queue.length === 0,
    detail: `exit code ${String(exitCode)}, the step is ${last?.state ?? "missing"}, ${String(queue.length)} commits left`,
  };
}

function stepsOnce({ killed, finished }: DrillEvidence): Check {
  const again = repeated(keyed(finished, "step"));
  const done = keyed(killed, "step").filter(isFinish).length;
  const restarted = stepRuns(finished.slice(killed.length)).length;
  const detail = again.length > 0
    ? `ran again: ${again.join(", ")}`
    : `${String(done)} steps finished before the kill, none ran again; ${String(restarted)} steps ran after it`;
  return { name: "No finished step ran twice", passed: again.length === 0, detail };
}

function effectsOnce({ finished }: DrillEvidence): Check {
  const effects = keyed(finished, "effect");
  const again = repeated(effects);
  const done = effects.filter(({ state }) => state === "done").length;
  const detail = again.length > 0 ? `happened again: ${again.join(", ")}` : `${String(done)} effects, each done once`;
  return { name: "No external effect happened twice", passed: again.length === 0, detail };
}

function pullsOnce({ finished, pulls }: DrillEvidence): Check {
  const duplicates = [...pulls].filter(([, found]) => found.length > 1).map(([branch, found]) => `${String(found.length)} from ${branch}`);
  const onGitHub = new Set([...pulls.values()].flat().map(({ number }) => number));
  const recorded = keyed(finished, "effect").filter(({ key, state }) => {
    const [sha = "", source = "", effect] = key.split(":");
    return state === "done" && effect === "pr" && pulls.has(branchFor(sha, source));
  });
  const isSame = recorded.length === onGitHub.size;
  const counts = `${String(onGitHub.size)} on GitHub, ${String(recorded.length)} in the ledger`;
  return {
    name: "No duplicate pull request",
    passed: duplicates.length === 0 && isSame,
    detail: duplicates.length > 0 ? `${counts}; ${duplicates.join(", ")}` : counts,
  };
}

/** Judges a drill from the ledger and from GitHub, not from what the runs printed. */
export function checkDrill(evidence: DrillEvidence): Check[] {
  return [wasKilledInside, wasContinued, stepsOnce, effectsOnce, pullsOnce].map((check) => check(evidence));
}

export function renderChecks(checks: readonly Check[]): string[] {
  const width = Math.max(...checks.map(({ name }) => name.length));
  const rows = checks.map(({ name, passed, detail }) => `${passed ? "PASS" : "FAIL"}  ${name.padEnd(width)}  ${detail}`);
  const passed = checks.every((check) => check.passed);
  return [`${"".padEnd(4)}  ${"Check".padEnd(width)}  Evidence`, ...rows, "", `Drill: ${passed ? "PASS" : "FAIL"}`];
}
