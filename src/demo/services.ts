import { appendFileSync, lstatSync, readFileSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import type { LanguageAdapter } from "../adapters/types.ts";
import { createTypeScriptAdapter } from "../adapters/typescript.ts";
import type { RunOverrides } from "../cli/run.ts";
import { fixtureGh } from "../drill/fixture.ts";
import type { TirionRequest, TirionRun } from "../tirion/run.ts";

/** Where the demo's links point. Never github.com: a name there can belong to a stranger. */
export const DEMO_URL = "https://example.com/demo";

export const DEMO_NOTICE =
  "Demo. Git, Omega, StrykerJS and the tests are real. Tirion's answers, GitHub and SonarQube are canned.";

/** Tirion's canned answers: a test appended to a test file, by the source file in the prompt. */
const ANSWERS: readonly { source: string; testFile: string; test: string }[] = [
  {
    source: "src/shipping.ts",
    testFile: "test/shipping.test.ts",
    test: `
test("an order of exactly 50 ships free", () => {
  expect(shipsFree(50)).toBe(true);
});
`,
  },
  {
    // Fails on purpose: pageCount(20, 10) is 3.
    source: "src/pages.ts",
    testFile: "test/pages.test.ts",
    test: `
test("20 items fill 2 pages of 10", () => {
  expect(pageCount(20, 10)).toBe(2);
});
`,
  },
];

/** Stands in for Tirion: appends the canned test for the file that the prompt names. */
export function demoTirion({ cwd, promptFile }: TirionRequest): Promise<TirionRun> {
  const prompt = readFileSync(promptFile, "utf8");
  const answer = ANSWERS.find(({ source }) => prompt.includes(source));
  if (answer === undefined) return Promise.reject(new Error("the demo has no answer for this prompt"));
  appendFileSync(join(cwd, answer.testFile), answer.test);
  return Promise.resolve({ status: "done", sessionId: "demo", finalText: "", attempts: 1, vortexReady: false });
}

function exists(path: string): boolean {
  try {
    lstatSync(path);
    return true;
  } catch {
    return false;
  }
}

/** Links `<worktree>/node_modules` to `modules`, if it has none. */
export function linkModules(worktree: string, modules: string): void {
  const link = join(worktree, "node_modules");
  // Stryker copies the worktree to a sandbox, so a node_modules in a parent directory is not enough.
  if (!exists(link)) symlinkSync(modules, link, "dir");
}

/** The real TypeScript adapter, whose install links the demo's tools instead. */
function demoAdapters(dir: string, modules: string): Pick<LanguageAdapter, "detect"> {
  const typescript = createTypeScriptAdapter({ mutationWorkers: 2, toolDir: join(dir, "tools") });
  return {
    detect: (repo) => {
      const adapter = typescript.detect(repo);
      // A class instance: a spread copy would lose its methods.
      if (adapter !== undefined) {
        adapter.install = () => {
          linkModules(repo, modules);
          return Promise.resolve();
        };
      }
      return adapter;
    },
  };
}

/**
 * The services of the demo in `dir`, whose tools are in `modules`. Git, Omega, StrykerJS and the
 * tests are real; GitHub, SonarQube and Tirion are canned. No agent or reviewer asks a model.
 */
export function demoOverrides(dir: string, modules: string): RunOverrides {
  return {
    gh: fixtureGh(dir, DEMO_URL),
    repoUrl: DEMO_URL,
    notice: DEMO_NOTICE,
    services: {
      sonar: {
        waitForAnalysis: (_target, commit) => Promise.resolve({ commit, date: new Date().toISOString() }),
        newIssues: () => Promise.resolve([]),
        qualityGate: () => Promise.resolve({ status: "passed", conditions: [] }),
        issueStates: (keys) => Promise.resolve(new Map(keys.map((key) => [key, "closed" as const]))),
        newHotspots: () => Promise.resolve([]),
      },
      tirion: demoTirion,
      adapters: demoAdapters(dir, modules),
    },
  };
}
