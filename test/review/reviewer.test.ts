import { describe, expect, it } from "vitest";
import type { AgentAnswer, AgentUse, TextJob } from "../../src/agents/run-agent.ts";
import { createReviewer, cutDiff, MAX_DIFF_LENGTH, type ReviewInput } from "../../src/review/reviewer.ts";

const USE: AgentUse = { name: "reviewer", source: "model", calls: 1, tokens: 7 };
const INPUT: ReviewInput = {
  commit: "abcdef1234",
  task: "Fix the rounding in src/money.ts",
  claim: "Fixed the rounding and added a test.",
  diff: "--- a/src/money.ts\n+++ b/src/money.ts\n-Math.floor\n+Math.round",
  evidence: "pnpm test passed",
};

/** Gives a prepared text, no answer, or throws. */
class FakeAgents {
  answer: string | { rules: string } | Error = "VERDICT: CORRECT";
  readonly jobs: TextJob[] = [];

  askText(job: TextJob): Promise<AgentAnswer<string>> {
    this.jobs.push(job);
    const { answer } = this;
    if (answer instanceof Error) return Promise.reject(answer);
    if (typeof answer === "string") return Promise.resolve({ source: "model", value: answer, use: USE });
    return Promise.resolve({ source: "rules", use: { ...USE, source: "rules", reason: answer.rules } });
  }
}

async function reviewWith(answer: FakeAgents["answer"], input: ReviewInput = INPUT) {
  const agents = new FakeAgents();
  agents.answer = answer;
  const review = await createReviewer(agents).review(input);
  return { review, agents };
}

describe("createReviewer", () => {
  it("asks once as the reviewer, with a limit of 3 minutes, and puts the diff in the prompt", async () => {
    const { agents } = await reviewWith("VERDICT: CORRECT");
    expect(agents.jobs).toHaveLength(1);
    const [job] = agents.jobs;
    expect(job).toMatchObject({ name: "reviewer", commit: "abcdef1234", timeoutMs: 180_000 });
    expect(job?.prompt).toContain(INPUT.task);
    expect(job?.prompt).toContain(INPUT.claim);
    expect(job?.prompt).toContain(INPUT.evidence);
    expect(job?.prompt).toContain("WORKSPACE DIFF:");
    expect(job?.prompt).toContain("+Math.round");
    expect(job?.prompt).toMatch(/single line/);
  });

  it("approves VERDICT: CORRECT", async () => {
    const { review } = await reviewWith("VERDICT: CORRECT");
    expect(review).toEqual({ state: "approved", reason: "the reviewer found no flaw", rounds: 1, use: USE });
  });

  it("objects to VERDICT: WRONG with a flaw, cut to 500 characters", async () => {
    const { review } = await reviewWith("VERDICT: WRONG\nFLAW: the test asserts nothing");
    expect(review).toMatchObject({ state: "objected", reason: "the test asserts nothing", rounds: 1, use: USE });

    const long = await reviewWith(`VERDICT: WRONG\nFLAW: ${"x".repeat(900)}`);
    expect(long.review.state).toBe("objected");
    expect(long.review.reason).toHaveLength(500);
  });

  it("is unsure about VERDICT: WRONG without a flaw", async () => {
    const { review } = await reviewWith("VERDICT: WRONG");
    expect(review).toMatchObject({ state: "unsure", reason: "the reviewer could not confirm the change", use: USE });
  });

  it("is unsure about VERDICT: UNCERTAIN, with its flaw as the reason", async () => {
    const { review } = await reviewWith("VERDICT: UNCERTAIN\nFLAW: no test covers negative amounts");
    expect(review).toMatchObject({ state: "unsure", reason: "no test covers negative amounts" });
  });

  it("is unsure about a text without a verdict", async () => {
    const { review } = await reviewWith("Looks fine to me.");
    expect(review).toMatchObject({ state: "unsure", reason: "the reviewer could not confirm the change" });
  });

  it("is unavailable after an empty answer", async () => {
    const { review } = await reviewWith("  ");
    expect(review).toMatchObject({ state: "unavailable", rounds: 1, use: USE });
    expect(review.reason).toContain("no judgement");
  });

  it("is unavailable when the fixed rules decide, with the reason from use", async () => {
    const { review } = await reviewWith({ rules: "the limit of 4 model calls for this commit is reached" });
    expect(review).toMatchObject({
      state: "unavailable",
      reason: "the limit of 4 model calls for this commit is reached",
      use: { name: "reviewer", source: "rules" },
    });
  });

  it("is unavailable when askText throws, and does not throw itself", async () => {
    const { review } = await reviewWith(new Error("the runner broke"));
    expect(review).toMatchObject({
      state: "unavailable",
      reason: "the runner broke",
      rounds: 1,
      use: { name: "reviewer", source: "rules", calls: 0, tokens: 0 },
    });
  });

  it("cuts a diff over the limit and says so in its last line", async () => {
    const diff = `+${"a".repeat(MAX_DIFF_LENGTH + 100)}`;
    const { agents } = await reviewWith("VERDICT: CORRECT", { ...INPUT, diff });
    const prompt = agents.jobs[0]?.prompt ?? "";
    expect(prompt).toContain(`[diff cut to 30000 of ${String(diff.length)} characters]`);
    expect(prompt).not.toContain("a".repeat(MAX_DIFF_LENGTH));
  });
});

describe("cutDiff", () => {
  it("keeps a short diff and cuts a long one to the limit, with a note in the last line", () => {
    expect(cutDiff("+x")).toBe("+x");
    const cut = cutDiff("y".repeat(MAX_DIFF_LENGTH + 1));
    expect(cut).toHaveLength(MAX_DIFF_LENGTH);
    expect(cut.split("\n").at(-1)).toBe(`[diff cut to 30000 of ${String(MAX_DIFF_LENGTH + 1)} characters]`);
  });
});
