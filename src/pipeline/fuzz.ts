import type { FileRanges, TestCase } from "../adapters/types.ts";
import { fuzzPrompt } from "../tirion/prompts.ts";
import { askTirion } from "./ask-tirion.ts";
import { branchFor, detectAdapter, inCheckout, sourceFiles } from "./checkout.ts";
import { describeError, StepLeftOpen } from "./failure.ts";
import { FixCheckout } from "./fix-checkout.ts";
import type { FixJob } from "./fixer.ts";
import { NOTHING_USED } from "./guardrails.ts";
import { Meter } from "./meter.ts";
import { resultOf, shortSha, type Fix, type FixOutcome, type StageContext } from "./types.ts";

const MAX_FAILURE_LENGTH = 2000;

type NoFinding = Extract<FixOutcome, { state: "none" }>;

function none(reason: string): NoFinding {
  return { state: "none", reason };
}

function exhaustedReason(meter: Meter): string | undefined {
  const exhausted = meter.exhausted(["minutes", "tirionRuns"]);
  return exhausted.length > 0 ? `budget used up: ${exhausted.join(", ")}` : undefined;
}

/** The tests of one run in the property test files, without skipped ones. */
async function propertyTests({ checkout, meter }: FixJob, files: ReadonlySet<string>): Promise<TestCase[]> {
  const run = await meter.time(() => checkout.adapter.runTests());
  return run.tests.filter(({ file, status }) => files.has(file) && status !== "skipped");
}

function failedIn(tests: readonly TestCase[]): TestCase[] {
  return tests.filter(({ status }) => status === "failed");
}

/** A file that did not load is one failed test with an empty name. */
function notLoaded(failed: readonly TestCase[]): NoFinding | undefined {
  const files = [...new Set(failed.filter(({ name }) => name === "").map(({ file }) => file))];
  return files.length > 0 ? none(`a property test file did not load: ${files.join(", ")}`) : undefined;
}

function names(tests: readonly TestCase[]): string {
  return tests.map(({ file, name }) => `${file}: ${name}`).join(", ");
}

/**
 * Runs the suite and looks only at the property tests. A failure must happen twice to count: the
 * output of the second run has the counterexample.
 */
async function judge(job: FixJob, files: ReadonlySet<string>, head: string): Promise<FixOutcome> {
  const first = await propertyTests(job, files);
  if (first.length === 0) return none("no property test ran");
  const failed = failedIn(first);
  const broken = notLoaded(failed);
  if (broken !== undefined) return broken;
  if (failed.length === 0) return none(`${String(first.length)} ${first.length === 1 ? "property" : "properties"} held`);
  const again = failedIn(await propertyTests(job, files));
  if (again.length === 0) return none(`not reproducible: ${names(failed)} failed once, then passed`);
  const brokenAgain = notLoaded(again);
  if (brokenAgain !== undefined) return brokenAgain;
  // No `command`: a normal checkout lacks the library, so the file does not run there.
  const failures = again.map(({ file, name, failure = "" }) => ({ file, name, output: failure.slice(0, MAX_FAILURE_LENGTH) }));
  return { state: "suspected-bug", branch: job.branch, head, failures };
}

/**
 * Has Tirion write property tests for the changed functions and runs them. Only a failure that
 * happens twice is a finding: `suspected-bug`. Everything else is `none` with the reason, since the
 * file is not kept: the repository does not have the library.
 */
export async function fuzzChanges(job: FixJob): Promise<FixOutcome> {
  const { context, checkout, base, meter, sessions } = job;
  const { deps, sha } = context;
  const { adapter, worktree } = checkout;
  const files: FileRanges[] = sourceFiles(resultOf(context, "intake").files, adapter);
  if (files.length === 0) return none("no source lines changed");
  const library = await meter.time(() => adapter.prepareFuzz());
  const used = exhaustedReason(meter);
  if (used !== undefined) return none(used);
  const { maxFunctions, runsPerProperty } = deps.config.fuzz;
  const seed = Number.parseInt(sha.slice(0, 7), 16);
  const mustNeverBreak = deps.config.scope.mustNeverBreak;
  const prompt = fuzzPrompt({ files, adapter, library, maxFunctions, runs: runsPerProperty, seed, mustNeverBreak });
  const run = await askTirion(deps, meter, { name: `${shortSha(sha)}-fuzzer`, cwd: worktree.dir, prompt, sessions });
  if (run.status === "parked") return none(`Tirion stopped (${run.reason}): ${run.detail}`);

  const head = await checkout.commit(`test: property tests for ${shortSha(sha)}\n\nWritten by Tirion for Night Audit.`);
  if (head === base) return none("Tirion wrote no property tests");
  const expected = new Set(files.map(({ path }) => adapter.fuzzFileFor(path)));
  const others = (await checkout.paths(head)).filter((path) => !expected.has(path));
  if (others.length > 0) return none(`Tirion changed other files than the property tests: ${others.join(", ")}`);
  Object.assign(job.accepted, { prompt, finalText: run.finalText });
  return judge(job, expected, head);
}

/** The job within its own limit, in its own checkout. */
async function fuzzIn(context: StageContext, meter: Meter, sessions: string[]): Promise<FixOutcome> {
  const { deps, sha } = context;
  const { base, files } = resultOf(context, "intake");
  if (sourceFiles(files, detectAdapter(deps, deps.git.dir)).length === 0) return none("no source lines changed");
  const used = exhaustedReason(meter);
  if (used !== undefined) return none(used);
  const branch = branchFor(sha, "fuzzer");
  return inCheckout(context, branch, base, async (worktree, adapter) => {
    const checkout = await meter.time(() => FixCheckout.prepare(worktree, adapter, base, deps.log));
    return fuzzChanges({ context, checkout, branch, base, meter, sessions, accepted: { prompt: "", finalText: "" } });
  });
}

/**
 * The fix of the `fuzzer`: never `parked`. An error, also in the preparation of the checkout, is
 * `none` with the reason, so that only a suspected bug can park the commit. It has a meter of its own,
 * with the smaller of `fuzz.minutesPerCommit` and what is left; what it used counts for the commit.
 */
export async function fuzzFix(context: StageContext, commit: Meter): Promise<Fix> {
  const { config, clock, log } = context.deps;
  const left = commit.remaining;
  const limits = { minutes: Math.min(config.fuzz.minutesPerCommit, left.minutes), mutants: 0, tirionRuns: left.tirionRuns };
  const meter = new Meter(limits, NOTHING_USED, clock);
  const sessions: string[] = [];
  let outcome: FixOutcome;
  try {
    outcome = await fuzzIn(context, meter, sessions);
  } catch (error) {
    // The run's time is up: the step stays open and starts again.
    if (error instanceof StepLeftOpen) throw error;
    outcome = none(describeError(error));
  } finally {
    commit.spend(meter.used);
  }
  log(`fixer: property tests for ${shortSha(context.sha)}: ${outcome.state === "none" ? outcome.reason : outcome.state}`);
  return { source: "fuzzer", ...outcome, ...(sessions.length > 0 && { sessions }) };
}
