import { describe, expect, it } from "vitest";
import { fuzzPrompt, type FuzzJob } from "../../src/tirion/prompts.ts";

const adapter = { fuzzFileFor: (path: string) => path.replace(/^src\/(.*)\.ts$/, "test/$1.fuzz.test.ts") };

function job(overrides: Partial<FuzzJob> = {}): FuzzJob {
  return {
    files: [
      { path: "src/price.ts", ranges: [{ start: 3, end: 8 }] },
      { path: "src/price.ts", ranges: [{ start: 20, end: 20 }] },
      { path: "src/cart.ts", ranges: [] },
    ],
    adapter,
    library: "fast-check",
    maxFunctions: 3,
    runs: 1000,
    seed: 42,
    ...overrides,
  };
}

describe("fuzzPrompt", () => {
  it("lists the changed lines and each file to write once", () => {
    const prompt = fuzzPrompt(job());
    expect(prompt).toContain('- "src/price.ts": lines 3-8\n- "src/price.ts": line 20\n');
    expect(prompt).not.toContain("src/cart.ts");
    expect(prompt.match(/test\/price\.fuzz\.test\.ts/g)).toHaveLength(1);
    expect(prompt).toContain("Write only the files listed above.");
  });

  it("has the limit, the seed, the run count and the rules for fast-check", () => {
    const prompt = fuzzPrompt(job({ maxFunctions: 2, runs: 500, seed: 7 }));
    expect(prompt).toContain("Take at most 2 exported, pure functions among the changed lines");
    expect(prompt).toContain("no I/O, time, randomness or network");
    expect(prompt).toContain("If no function fits, write nothing");
    expect(prompt).toContain('import * as fc from "fast-check"');
    expect(prompt).toContain("await fc.assert(fc.property(...), { seed: 7, numRuns: 500 })");
    expect(prompt).toContain("round trip, idempotence");
    expect(prompt).toContain("Never repeat the implementation");
    expect(prompt).toContain("never edit a failing property to make it pass");
    expect(prompt).toContain("Never weaken a test");
  });

  it("has the settings for Hypothesis", () => {
    const prompt = fuzzPrompt(job({ library: "hypothesis", runs: 200 }));
    expect(prompt).toContain("@settings(max_examples=200, deadline=None, derandomize=True, database=None)");
    expect(prompt).not.toContain("fast-check");
  });

  it("names the parts that must never break, if any", () => {
    expect(fuzzPrompt(job({ mustNeverBreak: ["money math"] }))).toContain("## Parts that must never break\n\n- money math");
    expect(fuzzPrompt(job())).not.toContain("must never break");
  });

  it("refuses a job without changed lines", () => {
    expect(() => fuzzPrompt(job({ files: [{ path: "src/a.ts", ranges: [] }] }))).toThrow("no changed lines");
  });
});
