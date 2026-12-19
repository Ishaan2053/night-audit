import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { FileRanges, Mutant, RepoAdapter, TestRun } from "../adapters/types.ts";
import type { RunOverrides } from "../cli/run.ts";
import { systemClock } from "../clock.ts";
import { CONFIG_FILE } from "../config/load.ts";
import { openGit, type Git } from "../git/command.ts";
import type { Gh } from "../git/github.ts";

/** The repository name that the fake GitHub answers for. */
export const FIXTURE_REPO = "nightaudit/drill";

const SOURCE_FILE = "src/price.ts";
const OLD_TEST = "test/old.test.ts";
const NEW_TEST = "test/price.test.ts";

const CONFIG = `repo: ${FIXTURE_REPO}
sonar:
  organization: drill
  projectKey: drill
report:
  html: false
  image: false
`;

/** Writes `text` to `path` in `dir`, with the directories it needs. */
export function writeIn(dir: string, path: string, text: string): void {
  mkdirSync(dirname(join(dir, path)), { recursive: true });
  writeFileSync(join(dir, path), text);
}

function cloneIn(dir: string): string {
  return join(dir, "clone");
}

/** The bare repository that the fixture pushes to, which stands in for GitHub's. */
export function originIn(dir: string): string {
  return join(dir, "origin.git");
}

/** One commit of a fixture: its message and the files it writes, by path. */
export interface FixtureCommit {
  message: string;
  files: Readonly<Record<string, string>>;
}

const DRILL_COMMITS: readonly FixtureCommit[] = [
  {
    message: "feat: free articles",
    files: {
      [OLD_TEST]: "// tests nothing about the price\n",
      [SOURCE_FILE]: "export const isFree = (price: number): boolean => price <= 0;\n",
    },
  },
];

/** Who commits in a fixture. */
export interface FixtureUser {
  name: string;
  email: string;
}

const DRILL_USER: FixtureUser = { name: "Night Audit drill", email: "drill@example.com" };

/**
 * Creates `<dir>/clone` and its bare `origin` at `<dir>/origin.git`, both on `main` and with `user`
 * as the committer. Returns the clone, which has no commit yet.
 */
export async function createClone(dir: string, user: FixtureUser = DRILL_USER): Promise<Git> {
  const [clone, origin] = [cloneIn(dir), originIn(dir)];
  mkdirSync(clone, { recursive: true });
  mkdirSync(origin, { recursive: true });
  const git = openGit(clone);
  for (const [repo, ...options] of [[git], [openGit(origin), "--bare"]] as [Git, ...string[]][]) {
    await repo.run(["init", "--quiet", "--initial-branch=main", ...options]);
    await repo.run(["config", "user.name", user.name]);
    await repo.run(["config", "user.email", user.email]);
  }
  // Origin borrows the clone's objects. Sandboxes can refuse to move them between directories.
  writeFileSync(join(origin, "objects", "info", "alternates"), `${join(clone, ".git", "objects")}\n`);
  await git.run(["remote", "add", "origin", origin]);
  return git;
}

/**
 * Creates a repository and a bare `origin`, with the config in the first commit. Returns the clone.
 * By default it has one weakly tested commit.
 */
export async function createFixture(dir: string, commits: readonly FixtureCommit[] = DRILL_COMMITS): Promise<string> {
  const git = await createClone(dir);
  const clone = git.dir;
  writeIn(clone, CONFIG_FILE, CONFIG);
  writeIn(clone, ".gitignore", ".nightaudit/\nreports/\n");
  for (const { message, files } of commits) {
    for (const [path, text] of Object.entries(files)) writeIn(clone, path, text);
    await git.run(["add", "--all"]);
    await git.run(["commit", "--quiet", "--no-gpg-sign", "--message", message]);
  }
  await git.run(["push", "--quiet", "origin", "main"]);
  return clone;
}

export interface DrillPull {
  number: number;
  url: string;
  state: "OPEN" | "MERGED";
  headRefName: string;
  headRefOid: string;
  isCrossRepository: false;
  mergeCommit: { oid: string } | null;
  statusCheckRollup: { name: string; status: string; conclusion: string }[];
}

function pullsFile(dir: string): string {
  return join(dir, "github.json");
}

/** Every pull request that the fake GitHub of the fixture in `dir` has. */
export function fixturePulls(dir: string): DrillPull[] {
  const file = pullsFile(dir);
  return existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as DrillPull[]) : [];
}

/**
 * A GitHub that keeps its pull requests in a file, so that it does not forget them at the kill. Pull
 * requests are at `<urlBase>/pull/<n>`.
 */
export function fixtureGh(dir: string, urlBase = `https://github.com/${FIXTURE_REPO}`): Gh {
  const file = pullsFile(dir);
  const origin = openGit(originIn(dir));
  const load = (): DrillPull[] => fixturePulls(dir);
  const save = (pulls: readonly DrillPull[]): void => {
    writeFileSync(file, JSON.stringify(pulls, null, 2));
  };

  const create = async (branch: string): Promise<string> => {
    const pulls = load();
    const number = pulls.length + 1;
    const url = `${urlBase}/pull/${String(number)}`;
    const headRefOid = (await origin.run(["rev-parse", `refs/heads/${branch}`])).trim();
    const statusCheckRollup = [{ name: "test", status: "COMPLETED", conclusion: "SUCCESS" }];
    // Like a careless GitHub, it accepts a second pull request from the same branch.
    save([...pulls, { number, url, state: "OPEN", headRefName: branch, headRefOid, isCrossRepository: false, mergeCommit: null, statusCheckRollup }]);
    return `${url}\n`;
  };

  const merge = async (pull: DrillPull): Promise<string> => {
    const oid = (await origin.run(["commit-tree", `${pull.headRefOid}^{tree}`, "-p", "main", "-m", "test: squashed"])).trim();
    await origin.run(["update-ref", "refs/heads/main", oid]);
    save(load().map((other) => (other.number === pull.number ? { ...pull, state: "MERGED", mergeCommit: { oid } } : other)));
    return "";
  };

  return async (args) => {
    const branch = args[args.indexOf("--head") + 1] ?? "";
    if (args[1] === "list") return JSON.stringify(load().filter(({ headRefName }) => headRefName === branch));
    if (args[1] === "create") return create(branch);
    const pull = load().find(({ number }) => String(number) === args[2]);
    if (pull === undefined) throw new Error(`the drill has no answer for gh ${args.slice(0, 3).join(" ")}`);
    return args[1] === "merge" ? merge(pull) : JSON.stringify(pull);
  };
}

/** One mutant per changed file, which survives until the new test file exists. */
function fixtureAdapter(dir: string): RepoAdapter {
  const hasNewTest = (): boolean => existsSync(join(dir, NEW_TEST));
  const run = (): TestRun => {
    const files = hasNewTest() ? [OLD_TEST, NEW_TEST] : [OLD_TEST];
    return { passed: true, tests: files.map((file) => ({ file, name: "works", status: "passed" })) };
  };
  const mutants = (files: readonly FileRanges[]): Mutant[] =>
    files.map(({ path, ranges }) => ({
      file: path,
      line: ranges[0]?.start ?? 1,
      mutator: "EqualityOperator",
      status: hasNewTest() ? "killed" : "survived",
      replacement: "price < 0",
      killedBy: [],
    }));
  return {
    install: () => Promise.resolve(),
    runTests: () => Promise.resolve(run()),
    baselineFlaky: () => Promise.resolve({ flaky: [], failing: [] }),
    mutate: (files) => Promise.resolve({ status: "tested", mutants: mutants(files), skipped: [] }),
    isTestPath: (path) => path.startsWith("test/"),
    testFileFor: () => NEW_TEST,
    prepareFuzz: () => Promise.resolve("fast-check"),
    fuzzFileFor: (path) => `test/${path}.fuzz.test.ts`,
    testCommand: (file) => `pnpm install && pnpm exec vitest run ${file}`,
  };
}

/** Stands in for GitHub, SonarQube, Tirion and the test tools. Git, Omega and the ledger are real. */
export function fixtureOverrides(dir: string, fixerMs: number): RunOverrides {
  return {
    gh: fixtureGh(dir),
    services: {
      sonar: {
        waitForAnalysis: (_target, commit) => Promise.resolve({ commit, date: new Date().toISOString() }),
        newIssues: () => Promise.resolve([]),
        qualityGate: () => Promise.resolve({ status: "passed", conditions: [] }),
        issueStates: (keys) => Promise.resolve(new Map(keys.map((key) => [key, "closed" as const]))),
        newHotspots: () => Promise.resolve([]),
      },
      tirion: async ({ cwd }) => {
        await systemClock.sleep(fixerMs);
        writeIn(cwd, NEW_TEST, "// tests that 0 is free\n");
        return { status: "done", sessionId: "drill", finalText: "", attempts: 1, vortexReady: false };
      },
      adapters: { detect: fixtureAdapter },
    },
  };
}
