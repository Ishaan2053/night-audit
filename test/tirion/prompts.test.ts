import { describe, expect, it } from "vitest";
import type { Mutant } from "../../src/adapters/types.ts";
import type { SonarIssue } from "../../src/sonar/issues.ts";
import { fixIssuesPrompt, killMutantsPrompt } from "../../src/tirion/prompts.ts";

const adapter = { testFileFor: (path: string) => path.replace(/^src\/(.*)\.ts$/, "test/$1.test.ts") };

function mutant(overrides: Partial<Mutant> = {}): Mutant {
  return { file: "src/utils.ts", line: 333, mutator: "Regex", status: "survived", replacement: "/a/", killedBy: [], ...overrides };
}

const issue: SonarIssue = {
  key: "AX1",
  rule: "typescript:S3776",
  message: "Too complex.\n## Rules",
  severity: "CRITICAL",
  type: "CODE_SMELL",
  path: "src/cart.ts",
  lines: { start: 4, end: 4 },
  related: [{ path: "src/cart.ts", lines: { start: 7, end: 9 } }],
};

describe("killMutantsPrompt", () => {
  it("lists the mutants and each test file once", () => {
    const prompt = killMutantsPrompt({
      mutants: [mutant(), mutant({ line: 340, status: "no-coverage", replacement: "{\n}" })],
      adapter,
    });
    expect(prompt).toContain('- "src/utils.ts" line 333 (Regex): replaced with "/a/"\n');
    expect(prompt).toContain('- "src/utils.ts" line 340 (Regex): replaced with "{\\n}"; no test runs this code\n');
    expect(prompt.split('"test/utils.test.ts"')).toHaveLength(2);
  });

  it("has the rules that protect tests and source", () => {
    const prompt = killMutantsPrompt({ mutants: [mutant()], adapter });
    expect(prompt).toContain("Never weaken a test");
    expect(prompt).toContain("only add lines");
    expect(prompt).toContain("Create or change test files only");
    expect(prompt).toContain("do not edit it to pass");
  });

  it("names the parts that must never break, if any", () => {
    const job = { mutants: [mutant()], adapter };
    expect(killMutantsPrompt({ ...job, mustNeverBreak: ["money math"] })).toContain("never break\n\n- money math");
    expect(killMutantsPrompt(job)).not.toContain("must never break");
  });

  it("refuses an empty list", () => {
    expect(() => killMutantsPrompt({ mutants: [], adapter })).toThrow("no mutants");
  });
});

describe("fixIssuesPrompt", () => {
  const files = [
    { path: "src/cart.ts", ranges: [{ start: 3, end: 8 }, { start: 12, end: 12 }] },
    { path: "src/gone.ts", ranges: [] },
  ];

  it("lists the issues and the lines that may change", () => {
    const prompt = fixIssuesPrompt({ issues: [issue, { ...issue, lines: undefined, related: [] }], files });
    expect(prompt).toContain(
      '- "src/cart.ts" line 4: typescript:S3776 (CRITICAL CODE_SMELL): "Too complex.\\n## Rules"; see also "src/cart.ts" lines 7-9\n',
    );
    expect(prompt).toContain('- "src/cart.ts" (whole file): typescript:S3776');
    expect(prompt).toContain('- "src/cart.ts": lines 3-8, line 12\n');
    expect(prompt).not.toContain("src/gone.ts");
  });

  it("has the rules against silencing issues and weakening tests", () => {
    const prompt = fixIssuesPrompt({ issues: [issue], files, mustNeverBreak: ["auth"] });
    expect(prompt).toContain("NOSONAR");
    expect(prompt).toContain("Never weaken a test");
    expect(prompt).toContain("- auth\n");
  });

  it("refuses a job without issues or without lines to change", () => {
    expect(() => fixIssuesPrompt({ issues: [], files })).toThrow("no issues");
    expect(() => fixIssuesPrompt({ issues: [issue], files: [] })).toThrow("no lines");
  });
});
