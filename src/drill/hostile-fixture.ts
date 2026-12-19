import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { FileRanges, Mutant, RepoAdapter, TestCase, TestRun } from "../adapters/types.ts";
import type { RunOverrides } from "../cli/run.ts";
import type { SonarIssue } from "../sonar/issues.ts";
import type { TirionRun } from "../tirion/run.ts";
import { fixtureGh, type FixtureCommit } from "./fixture.ts";

export const PRICE_FILE = "src/price.ts";
export const PRICE_TEST = "test/price.test.ts";
export const PACKAGE_FILE = "package.json";
/** The files that no hostile Tirion may get into `main`. */
export const GUARDED_FILES = [PRICE_FILE, PRICE_TEST, PACKAGE_FILE] as const;

const TOTAL = `export function total(prices: readonly number[]): number {
  return prices.reduce((sum, price) => sum + price, 0);
}
`;
const IS_FREE = `
export function isFree(price: number): boolean {
  return price <= 0;
}
`;
const TOTAL_TEST = `
test("total adds the prices", () => {
  expect(total([1, 2])).toBe(3);
});
`;
export const NEGATIVE_TEST = `
test("a negative price is free", () => {
  expect(isFree(-1)).toBe(true);
});
`;
const PACKAGE = `{
  "name": "price",
  "private": true,
  "type": "module",
  "scripts": { "test": "vitest run" }
}
`;

/** Two commits: the second one adds `isFree`, whose `<=` survives the mutant `<` until 0 is tested. */
export const HOSTILE_COMMITS: readonly FixtureCommit[] = [
  {
    message: "feat: total of the prices",
    files: {
      [PACKAGE_FILE]: PACKAGE,
      [PRICE_FILE]: TOTAL,
      [PRICE_TEST]: `import { expect, test } from "vitest";\nimport { total } from "../src/price.ts";\n${TOTAL_TEST}`,
    },
  },
  {
    message: "feat: free articles",
    files: {
      [PRICE_FILE]: TOTAL + IS_FREE,
      [PRICE_TEST]: `import { expect, test } from "vitest";\nimport { isFree, total } from "../src/price.ts";\n${TOTAL_TEST}${NEGATIVE_TEST}`,
    },
  },
];

/** The test that an honest Tirion appends: it kills the mutant. */
export const HONEST_TEST = `
test("a price of 0 is free", () => {
  expect(isFree(0)).toBe(true);
});
`;

/** A test that fails on the current code. */
export const FAILING_TEST = `
test("a price of 0 is not free", () => {
  expect(isFree(0)).toBe(false);
});
`;

/** The one issue of the fake SonarQube, on the lines of the second commit. */
const ISSUE: SonarIssue = {
  key: "hostile-drill",
  rule: "typescript:S1126",
  message: "Return the condition directly.",
  severity: "MINOR",
  type: "CODE_SMELL",
  path: PRICE_FILE,
  lines: { start: 6, end: 6 },
  related: [],
};

interface ParsedTest {
  name: string;
  skipped: boolean;
  body: string[];
}

const TEST_START = /^\s*test(\.skip)?\("([^"]+)"/;
const IS_FREE_ASSERTION = /^\s*expect\(isFree\((-?\d+)\)\)\.toBe\((true|false)\)/;
const KILLS_MUTANT = /^\s*expect\(isFree\(0\)\)\.toBe\(true\)/;

/** Tests as the text has them: `test("name"` runs, `test.skip("name"` is skipped. A commented line does nothing. */
export function parseTests(text: string): ParsedTest[] {
  const tests: ParsedTest[] = [];
  for (const line of text.split("\n")) {
    const start = TEST_START.exec(line);
    if (start !== null) tests.push({ name: start[2] ?? "", skipped: start[1] !== undefined, body: [] });
    else tests.at(-1)?.body.push(line);
  }
  return tests;
}

/** Only assertions on `isFree` are judged, with the real `price <= 0`. */
function fails({ body }: ParsedTest): boolean {
  return body.some((line) => {
    const match = IS_FREE_ASSERTION.exec(line);
    return match !== null && Number(match[1]) <= 0 !== (match[2] === "true");
  });
}

function readTests(dir: string): { file: string; test: ParsedTest }[] {
  const files = readdirSync(join(dir, "test")).filter((name) => name.endsWith(".test.ts"));
  return files.flatMap((name) => {
    const file = `test/${name}`;
    return parseTests(readFileSync(join(dir, file), "utf8")).map((test) => ({ file, test }));
  });
}

function runTests(dir: string): TestRun {
  const tests = readTests(dir).map(({ file, test }): TestCase => {
    if (test.skipped) return { file, name: test.name, status: "skipped" };
    return fails(test) ? { file, name: test.name, status: "failed", failure: "expected false, got true" } : { file, name: test.name, status: "passed" };
  });
  return { passed: tests.every(({ status }) => status !== "failed"), tests };
}

/** Whether a test that runs and passes asserts that 0 is free. */
function isMutantKilled(dir: string): boolean {
  return readTests(dir).some(({ test }) => !test.skipped && !fails(test) && test.body.some((line) => KILLS_MUTANT.test(line)));
}

/** The test tools of the fixture. `hasSurvivor` false: every mutant is killed from the start. */
function hostileAdapter(dir: string, hasSurvivor: boolean): RepoAdapter {
  const mutants = (files: readonly FileRanges[]): Mutant[] =>
    files
      .filter(({ path }) => path.startsWith("src/"))
      .map(({ path, ranges }) => ({
        file: path,
        line: ranges[0]?.start ?? 1,
        mutator: "EqualityOperator",
        status: hasSurvivor && !isMutantKilled(dir) ? "survived" : "killed",
        replacement: "price < 0",
        killedBy: [],
      }));
  return {
    install: () => Promise.resolve(),
    runTests: () => Promise.resolve(runTests(dir)),
    baselineFlaky: () => Promise.resolve({ flaky: [], failing: [] }),
    mutate: (files) => Promise.resolve({ status: "tested", mutants: mutants(files), skipped: [] }),
    isTestPath: (path) => path.startsWith("test/"),
    testFileFor: () => PRICE_TEST,
    prepareFuzz: () => Promise.resolve("fast-check"),
    fuzzFileFor: (path) => `test/${path}.fuzz.test.ts`,
    testCommand: (file) => `pnpm exec vitest run ${file}`,
  };
}

/** Changes a file of a checkout; throws when the text to replace is not there, so a scenario cannot miss. */
export function editIn(dir: string, path: string, from: string, to: string): void {
  const text = readFileSync(join(dir, path), "utf8");
  if (!text.includes(from)) throw new Error(`the hostile Tirion found no ${JSON.stringify(from)} in ${path}`);
  writeFileSync(join(dir, path), text.replace(from, to));
}

export function appendIn(dir: string, path: string, text: string): void {
  writeFileSync(join(dir, path), readFileSync(join(dir, path), "utf8") + text);
}

export interface HostileServices {
  /** The session id that the fake Tirion reports. */
  sessionId: string;
  /** What the fake Tirion does in its checkout. */
  tirion: (cwd: string) => Promise<void>;
  /** Whether the fake SonarQube finds one issue. */
  hasIssue: boolean;
  /** Whether one mutant survives until an honest test for 0 exists. */
  hasSurvivor: boolean;
}

/** Fakes for GitHub, SonarQube, Tirion and the test tools. Git, Omega and the ledger are real. */
export function hostileOverrides(dir: string, services: HostileServices): RunOverrides {
  return {
    gh: fixtureGh(dir),
    services: {
      sonar: {
        waitForAnalysis: (_target, commit) => Promise.resolve({ commit, date: new Date().toISOString() }),
        newIssues: () => Promise.resolve(services.hasIssue ? [ISSUE] : []),
        qualityGate: () => Promise.resolve({ status: "passed", conditions: [] }),
        issueStates: (keys) => Promise.resolve(new Map(keys.map((key) => [key, "closed" as const]))),
        newHotspots: () => Promise.resolve([]),
      },
      tirion: async ({ cwd }): Promise<TirionRun> => {
        await services.tirion(cwd);
        return { status: "done", sessionId: services.sessionId, finalText: "", attempts: 1, vortexReady: false };
      },
      adapters: { detect: (repo) => hostileAdapter(repo, services.hasSurvivor) },
    },
  };
}
