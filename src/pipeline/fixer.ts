import type { Mutant, RepoAdapter } from "../adapters/types.ts";
import { triageMutants, type Triage } from "../agents/triage.ts";
import type { AgentUse } from "../agents/run-agent.ts";
import type { Git } from "../git/command.ts";
import { branchFor, inCheckout } from "./checkout.ts";
import { FixCheckout } from "./fix-checkout.ts";
import { fixIssues } from "./fix-issues.ts";
import { classifyFailure, describeError, StepLeftOpen } from "./failure.ts";
import { fuzzFix } from "./fuzz.ts";
import { commitBudget, mutantKey } from "./guardrails.ts";
import { killMutants } from "./kill-mutants.ts";
import { Meter } from "./meter.ts";
import { recallSurvivors, type SurvivorMemory } from "./recall.ts";
import { reviewFix } from "./review-fix.ts";
import {
  lastFixerResult,
  resultOf,
  type Fix,
  type FixerResult,
  type FixOutcome,
  type FixSource,
  type StageContext,
} from "./types.ts";

export interface FixJob {
  context: StageContext;
  checkout: FixCheckout;
  branch: string;
  base: string;
  /** Shared by both fixes of the commit. The property tests have one of their own. */
  meter: Meter;
  /** The Tirion sessions of this fix only. */
  sessions: string[];
  /** Set by the work: the Tirion run whose work was accepted last. Untrusted text. */
  accepted: AcceptedRun;
  /** Advice on the surviving mutants. Only an answer of a model changes the work. */
  triage?: Triage | undefined;
  /** The memory of tried mutants for the survivors. Undefined when it is off. */
  memory?: SurvivorMemory | undefined;
}

export interface AcceptedRun {
  prompt: string;
  finalText: string;
}

const TRIAGE_MAX_MS = 5 * 60_000;

/**
 * Asks the triage agent about the survivors. Undefined when there are no agents, too little time is
 * left, or one survivor and nothing that must never break leave nothing to rank.
 */
async function askForTriage(context: StageContext, meter: Meter, survivors: readonly Mutant[]): Promise<Triage | undefined> {
  const { agents, config, git, log } = context.deps;
  const { mustNeverBreak } = config.scope;
  if (agents === undefined || survivors.length === 0) return undefined;
  if (meter.remainingMs < TRIAGE_MAX_MS) return undefined;
  if (survivors.length === 1 && mustNeverBreak.length === 0) return undefined;
  const { base } = resultOf(context, "intake");
  const timeoutMs = Math.min(TRIAGE_MAX_MS, meter.remainingMs);
  const triage = await meter.time(() =>
    triageMutants({
      agents,
      commit: context.sha,
      mutants: survivors,
      mustNeverBreak,
      readSource: (file) => git.run(["show", `${base}:${file}`]),
      timeoutMs,
    }),
  );
  // Advice only: without it, the fixed rules decide.
  if (triage.use.source === "rules") log(`fixer: no triage from the model, the fixed rules decide: ${triage.use.reason ?? "no reason given"}`);
  return triage;
}

/** When every survivor was tried on an earlier night, there is nothing for Tirion to do. */
function allRemembered(survivors: readonly Mutant[], memory: SurvivorMemory | undefined): Fix | undefined {
  if (memory === undefined || survivors.length === 0) return undefined;
  if (!survivors.every((mutant) => memory.skipped.has(mutantKey(mutant)))) return undefined;
  return { source: "mutator", state: "none", reason: `${String(survivors.length)} mutants unkilled, skipped: tried on an earlier night` };
}

function rememberedOf({ skipped }: SurvivorMemory): NonNullable<FixerResult["remembered"]> {
  return [...skipped].map(([key, firstSeen]) => ({ key, firstSeen }));
}

/** A fix that is finished is worth recording, also when the other one fails. That one is not tried again. */
async function keepingFinished(other: Fix | undefined, work: () => Promise<FixOutcome>): Promise<FixOutcome> {
  try {
    return await work();
  } catch (error) {
    const isFinished = other?.state === "ready" || other?.state === "suspected-bug";
    if (!isFinished || error instanceof StepLeftOpen) throw error;
    return { state: "parked", reason: describeError(error), cause: classifyFailure(error).cause };
  }
}

/**
 * The property tests, after the other two fixes. Undefined when `fuzz.enabled` is off. A suspected bug
 * of the new tests already waits for a person, so then there is no fuzzing.
 */
async function fuzzLast(context: StageContext, meter: Meter, tests: Fix, earlier: Fix | undefined): Promise<Fix | undefined> {
  if (!context.deps.config.fuzz.enabled) return undefined;
  if (earlier !== undefined) return earlier;
  if (tests.state === "suspected-bug") return { source: "fuzzer", state: "none", reason: "the new tests already found a suspected bug" };
  return fuzzFix(context, meter);
}

/**
 * Lets Tirion repair what the Analyst and the Mutator found. Each has its own branch, so that
 * new tests can be merged on their own when the policy does not allow source changes.
 *
 * After a retry of the commit, only a fix that was parked is made again. The other one may have been
 * pushed already: making it again would give its pull request a new head for no reason.
 */
export async function fixerStage(context: StageContext): Promise<FixerResult> {
  const { config, clock } = context.deps;
  const { base } = resultOf(context, "intake");
  const { survivors, used } = resultOf(context, "mutator");
  const meter = new Meter(commitBudget(config.budgets), used, clock);
  const reviews: AgentUse[] = [];

  type Work = (job: FixJob) => Promise<FixOutcome>;
  const attempt = async (source: FixSource, found: number, sessions: string[], work: Work): Promise<FixOutcome> => {
    if (found === 0) return { state: "none", reason: "nothing to fix" };
    const exhausted = meter.exhausted(["minutes", "tirionRuns"]);
    if (exhausted.length > 0) return { state: "parked", reason: `budget used up: ${exhausted.join(", ")}` };
    const branch = branchFor(context.sha, source);
    return inCheckout(context, branch, base, async (worktree: Git, adapter: RepoAdapter) => {
      const checkout = await meter.time(() => FixCheckout.prepare(worktree, adapter, base, context.deps.log));
      const job: FixJob = { context, checkout, branch, base, meter, sessions, accepted: { prompt: "", finalText: "" } };
      const outcome = await work(job);
      // After all checks of the code passed. Only advice: see `reviewFix`.
      return outcome.state === "ready" ? reviewFix(job, { source, ...outcome }, reviews) : outcome;
    });
  };
  const fix = async (source: FixSource, found: number, other: Fix | undefined, work: Work): Promise<Fix> => {
    const sessions: string[] = [];
    const outcome = await keepingFinished(other, () => attempt(source, found, sessions, work));
    return { source, ...outcome, ...(sessions.length > 0 && { sessions }) };
  };

  const before = lastFixerResult(context.deps.ledger, context.sha);
  const earlier = before?.fixes ?? [];
  const reusable = (source: FixSource): Fix | undefined =>
    earlier.find((candidate) => candidate.source === source && candidate.state !== "parked");
  const earlierIssues = reusable("analyst");

  // The tests come first: they are what can be merged without a person.
  const earlierTests = reusable("mutator");
  const triage = earlierTests === undefined ? await askForTriage(context, meter, survivors) : undefined;
  const memory = earlierTests === undefined ? await recallSurvivors(context, survivors, triage) : undefined;
  const kill: Work = (job) => killMutants({ ...job, triage, memory });
  const tests = earlierTests ?? allRemembered(survivors, memory) ?? (await fix("mutator", survivors.length, earlierIssues, kill));
  // After a retry that keeps the tests, what the first try found.
  const remembered = memory === undefined ? (before?.remembered ?? []) : rememberedOf(memory);
  const found = resultOf(context, "analyst").issues.length;
  const issues = earlierIssues ?? (await fix("analyst", found, tests, fixIssues));
  const fuzz = await fuzzLast(context, meter, tests, reusable("fuzzer"));
  const agents = [...(triage === undefined ? [] : [triage.use]), ...reviews];
  return {
    fixes: [tests, issues, ...(fuzz === undefined ? [] : [fuzz])],
    used: meter.used,
    ...(triage && { triage }),
    ...(agents.length > 0 && { agents }),
    ...(remembered.length > 0 && { remembered }),
  };
}
