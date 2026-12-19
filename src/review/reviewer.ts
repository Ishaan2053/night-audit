import { buildAdversarialVerifyPrompt, createModelAdversarialVerifier, type AdversarialVerifyResult } from "@future-agi/omega-core";
import type { AgentRunner, AgentUse } from "../agents/run-agent.ts";
import { describeError } from "../pipeline/failure.ts";

const NAME = "reviewer";
const TIMEOUT_MS = 3 * 60_000;
export const MAX_DIFF_LENGTH = 30_000;
export const MAX_REVIEW_REASON_LENGTH = 500;
/** What Omega writes when the skeptic named no flaw. */
const STOCK_REFUTATION = "The independent verifier could not confirm the task is fully and verifiably solved.";
export const ONE_LINE = "Write the FLAW on a single line: only the first line is read.";

export type ReviewState = "approved" | "objected" | "unsure" | "unavailable";
/** A type alias, so that it fits into the ledger. */
export type Review = { state: ReviewState; reason: string; rounds: number; use: AgentUse };

export interface ReviewInput {
  commit: string;
  /** The prompt that Tirion got. */
  task: string;
  /** Tirion's final text. */
  claim: string;
  diff: string;
  /** What our own checks found. */
  evidence: string;
  /** At most this long, and never longer than 3 minutes. */
  timeoutMs?: number;
}

/** Only advises. Never throws: without a judgement, the state is `unavailable`. */
export interface Reviewer {
  review(input: ReviewInput): Promise<Review>;
}

/** The prompt that the reviewer's model gets for a change: Omega's skeptic prompt and the one-line rule. */
export function reviewPrompt(input: Pick<ReviewInput, "task" | "claim" | "diff" | "evidence">): string {
  const prompt = buildAdversarialVerifyPrompt({
    task: input.task,
    claimedSolution: input.claim,
    evidence: input.evidence,
    turnEvidence: { workspaceDiff: cutDiff(input.diff) },
  });
  return `${prompt}\n${ONE_LINE}`;
}

/** Cuts the diff so that it fits, and says so in its last line. */
export function cutDiff(diff: string): string {
  if (diff.length <= MAX_DIFF_LENGTH) return diff;
  const note = `\n[diff cut to ${String(MAX_DIFF_LENGTH)} of ${String(diff.length)} characters]`;
  return diff.slice(0, MAX_DIFF_LENGTH - note.length) + note;
}

function noUse(): AgentUse {
  return { name: NAME, source: "rules", calls: 0, tokens: 0 };
}

function cut(text: string): string {
  return text.slice(0, MAX_REVIEW_REASON_LENGTH);
}

/** The order matters: with `verificationUnavailable`, `accept` is true, so it is never read. */
export function mapVerdict(result: AdversarialVerifyResult, use: AgentUse): Review {
  const base = { rounds: 1, use };
  if (result.verificationUnavailable !== undefined) {
    const reason = use.reason ?? `the reviewer gave no judgement (${result.verificationUnavailable})`;
    return { ...base, state: "unavailable", reason: cut(reason) };
  }
  if (result.verdict === "likely_correct") return { ...base, state: "approved", reason: "the reviewer found no flaw" };
  const refutation = result.refutation?.trim() ?? "";
  if (result.verdict === "likely_wrong" && refutation !== "" && refutation !== STOCK_REFUTATION) {
    return { ...base, state: "objected", reason: cut(refutation) };
  }
  const reason = refutation === "" || refutation === STOCK_REFUTATION ? "the reviewer could not confirm the change" : refutation;
  return { ...base, state: "unsure", reason: cut(reason) };
}

class OmegaReviewer implements Reviewer {
  readonly #agents: Pick<AgentRunner, "askText">;

  constructor(agents: Pick<AgentRunner, "askText">) {
    this.#agents = agents;
  }

  async review(input: ReviewInput): Promise<Review> {
    let use = noUse();
    try {
      const generate = async (prompt: string): Promise<string> => {
        const timeoutMs = Math.max(1, Math.min(TIMEOUT_MS, input.timeoutMs ?? TIMEOUT_MS));
        const job = { name: NAME, commit: input.commit, prompt: `${prompt}\n${ONE_LINE}`, timeoutMs };
        const answer = await this.#agents.askText(job).catch((error: unknown) => {
          use = { ...noUse(), reason: describeError(error) };
          throw error;
        });
        use = answer.use;
        if (answer.source === "rules") throw new Error(answer.use.reason ?? "the reviewer gave no answer");
        return answer.value;
      };
      const verifier = createModelAdversarialVerifier({ generate });
      const result = await verifier.verify({
        task: input.task,
        claimedSolution: input.claim,
        evidence: input.evidence,
        turnEvidence: { workspaceDiff: cutDiff(input.diff) },
      });
      return mapVerdict(result, use);
    } catch (error) {
      return { state: "unavailable", reason: cut(describeError(error)), rounds: 1, use };
    }
  }
}

/** A second look at Tirion's work. It only advises: it never blocks a merge or relaxes a rule. */
export function createReviewer(agents: Pick<AgentRunner, "askText">): Reviewer {
  return new OmegaReviewer(agents);
}
