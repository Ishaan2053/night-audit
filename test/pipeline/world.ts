import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Baseline, FileRanges, Mutant, MutationResult, RepoAdapter, TestRun } from "../../src/adapters/types.ts";
import type { AgentRunner } from "../../src/agents/run-agent.ts";
import type { CliOptions } from "../../src/cli/parser.ts";
import { runRun } from "../../src/cli/run.ts";
import { CommandError } from "../../src/git/command.ts";
import { findGit } from "../../src/git/executable.ts";
import { PullRequests } from "../../src/git/github.ts";
import type { KeepAwake } from "../../src/heartbeat/keep-awake.ts";
import { LEDGER_FILE, type Ledger } from "../../src/ledger/ledger.ts";
import { readLedger, type LedgerView } from "../../src/ledger/view.ts";
import type { PipelineDeps } from "../../src/pipeline/types.ts";
import type { SvgToPng } from "../../src/report/png.ts";
import type { Provenance } from "../../src/report/provenance.ts";
import type { Review, ReviewInput, Reviewer, ReviewState } from "../../src/review/reviewer.ts";
import type { AnalysisTarget, GateCondition, IssueState, QualityGate } from "../../src/sonar/client.ts";
import { hotspotsOnTouchedLines, type SonarHotspot } from "../../src/sonar/hotspots.ts";
import type { SonarIssue } from "../../src/sonar/issues.ts";
import type { SonarMcp } from "../../src/sonar/mcp.ts";
import type { TirionParkReason, TirionRequest, TirionRun } from "../../src/tirion/run.ts";
import { FakeGh } from "../git/fake-gh.ts";
import { FakeClock } from "../replay/fork.ts";

export const CONFIG = `repo: acme/shop
sonar:
  organization: acme
  projectKey: acme_shop
`;

/** What the fake converter draws: the signature of a PNG. */
/** What made a run of the world. */
export const WORLD_PROVENANCE: Provenance = { nightAudit: "0.1.0", commit: "abc1234", tirion: "0.5.0.983+a793bae22837", omega: "1.4.0", model: "none" };

export const FAKE_PNG = Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a);

export const TEST_FILE = "test/price.test.ts";
export const SOURCE_FILE = "src/price.ts";
/** Where the property tests of `SOURCE_FILE` go. */
export const FUZZ_FILE = "test/src/price.ts.fuzz.test.ts";

export const DONE: TirionRun = { status: "done", sessionId: "sess_1", finalText: "", attempts: 1, vortexReady: false };

export function parked(reason: TirionParkReason, detail: string): TirionRun {
  return { ...DONE, status: "parked", reason, detail };
}

function read(dir: string, path: string): string {
  return existsSync(join(dir, path)) ? readFileSync(join(dir, path), "utf8") : "";
}

export function write(dir: string, path: string, text: string): void {
  mkdirSync(dirname(join(dir, path)), { recursive: true });
  writeFileSync(join(dir, path), text);
}

/**
 * The text of the files decides what happens. A source line with `weak` has a mutant that survives
 * until the new tests contain `kills`; with `hard`, it always survives. Other lines have a mutant
 * that is killed. New tests with `BUG` fail, and so do all tests when the source has `broken`.
 *
 * Each line of `FUZZ_FILE` is a property: with `BUG` it fails, with `ONCE` it fails in the first run
 * that sees it, and with `NOLOAD` the file does not load.
 */
export class FakeAdapter implements RepoAdapter {
  readonly #dir: string;
  #fuzzRuns = 0;

  constructor(dir: string) {
    this.#dir = dir;
  }

  install(): Promise<void> {
    write(this.#dir, "lockfile", "created by the installation\n");
    return Promise.resolve();
  }

  runTests(): Promise<TestRun> {
    const broken = read(this.#dir, SOURCE_FILE).includes("broken");
    const tests: TestRun["tests"] = [];
    if (read(this.#dir, "test/old.test.ts") !== "") {
      tests.push({ file: "test/old.test.ts", name: "old", status: broken ? "failed" : "passed" });
    }
    const added = read(this.#dir, TEST_FILE);
    if (added !== "") {
      const failed = added.includes("BUG");
      tests.push({ file: TEST_FILE, name: "new", status: failed ? "failed" : "passed", ...(failed && { failure: "expected 1, got 2" }) });
    }
    tests.push(...this.#properties());
    return Promise.resolve({ passed: tests.every(({ status }) => status === "passed"), tests });
  }

  #properties(): TestRun["tests"] {
    const lines = read(this.#dir, FUZZ_FILE).split("\n").filter((line) => line !== "");
    if (lines.length === 0) return [];
    this.#fuzzRuns += 1;
    if (lines.some((line) => line.includes("NOLOAD"))) return [{ file: FUZZ_FILE, name: "", status: "failed", failure: "SyntaxError" }];
    return lines.map((name) => {
      const failed = name.includes("BUG") || (name.includes("ONCE") && this.#fuzzRuns === 1);
      return { file: FUZZ_FILE, name, status: failed ? "failed" : "passed", ...(failed && { failure: "Counterexample: [-1]" }) };
    });
  }

  baselineFlaky(): Promise<Baseline> {
    return Promise.resolve({ flaky: [], failing: [] });
  }

  mutate(files: readonly FileRanges[]): Promise<MutationResult> {
    const tested = read(this.#dir, TEST_FILE).includes("kills");
    const mutants = files.flatMap(({ path, ranges }) => {
      const lines = read(this.#dir, path).split("\n");
      return lines.flatMap((text, index): Mutant[] => {
        const line = index + 1;
        if (!ranges.some(({ start, end }) => start <= line && line <= end)) return [];
        const survives = text.includes("hard") || (text.includes("weak") && !tested);
        return [{ file: path, line, mutator: "Regex", status: survives ? "survived" : "killed", replacement: "/x/", killedBy: [] }];
      });
    });
    return Promise.resolve({ status: "tested", mutants, skipped: [] });
  }

  isTestPath(path: string): boolean {
    return path.startsWith("test/");
  }

  testFileFor(): string {
    return TEST_FILE;
  }

  prepareFuzz(): Promise<"fast-check"> {
    return Promise.resolve("fast-check");
  }

  fuzzFileFor(sourcePath: string): string {
    return `test/${sourcePath}.fuzz.test.ts`;
  }

  testCommand(file: string): string | undefined {
    return `pnpm install && pnpm exec vitest run ${file}`;
  }
}

/** An installation that fails because of the machine. */
export class BrokenInstall extends FakeAdapter {
  override install(): Promise<void> {
    return Promise.reject(new CommandError("pnpm install", "failed (1)", "EXDEV: cross-device link not permitted"));
  }
}

export const FAILED_CONDITION: GateCondition = { metric: "new_coverage", passed: false, actual: "10", threshold: "80" };

/**
 * CI, or the quality gate, fails on a head until its new tests contain `repaired`. A repair adds that
 * line. Decided from the text of the files, so that a new process sees the same.
 */
export function redUntilRepaired(world: World, red: "ci" | "gate"): void {
  const isRepaired = (head: string): boolean => world.fileAt(head, TEST_FILE).includes("repaired");
  if (red === "ci") {
    world.checksOn = (head) => [{ name: "test", status: "COMPLETED", conclusion: isRepaired(head) ? "SUCCESS" : "FAILURE" }];
  } else {
    world.gateOn = (head) => (isRepaired(head) ? "passed" : "failed");
    world.conditionsOn = (head) => (isRepaired(head) ? [] : [FAILED_CONDITION]);
  }
  const work = world.tirion;
  world.tirion = (request, prompt, call) => {
    if (!isRepairPrompt(prompt)) return work(request, prompt, call);
    write(request.cwd, TEST_FILE, `${read(request.cwd, TEST_FILE)}repaired\n`);
    return DONE;
  };
}

/** What has to survive when a test kills the process: GitHub does not forget, and calls are counted. */
interface FakeState {
  pulls: FakeGh["pulls"];
  creates: number;
  merges: number;
  tirionCalls: string[];
}

/** A repair prompt, as `repairPrompt` writes it. */
export function isRepairPrompt(prompt: string): boolean {
  return prompt.includes("repair the changes so that the checks pass");
}

function kindOf(prompt: string): string {
  if (isRepairPrompt(prompt)) return "repair";
  if (isReviewPrompt(prompt)) return "review";
  if (isFuzzPrompt(prompt)) return "fuzz";
  return prompt.includes("kill the surviving mutants") ? "mutants" : "issues";
}

/** A prompt for property tests, as `fuzzPrompt` writes it. */
export function isFuzzPrompt(prompt: string): boolean {
  return prompt.includes("Write property tests for changed functions");
}

/** A prompt that answers an objection of the second agent, as `reviewPrompt` writes it. */
export function isReviewPrompt(prompt: string): boolean {
  return prompt.includes("A second agent reviewed them and objected");
}

export function reviewOf(state: ReviewState, reason: string): Review {
  return { state, reason, rounds: 1, use: { name: "reviewer", source: state === "unavailable" ? "rules" : "model", calls: 1, tokens: 5 } };
}

/** Gives the prepared reviews in order; the last one again and again. */
export class ReviewerScript implements Reviewer {
  readonly inputs: ReviewInput[] = [];
  readonly #answers: readonly Review[];

  constructor(...answers: Review[]) {
    this.#answers = answers;
  }

  review(input: ReviewInput): Promise<Review> {
    this.inputs.push(input);
    const answer = this.#answers[Math.min(this.inputs.length, this.#answers.length) - 1];
    if (answer === undefined) throw new Error("no review prepared");
    return Promise.resolve(answer);
  }
}

/** Fakes of everything outside the pipeline except git, for one clone. Runs the real command. */
export class World {
  readonly clone: string;
  readonly clock = new FakeClock();
  readonly gh = new FakeGh();
  readonly lines: string[] = [];
  readonly analysed: { target: unknown; commit: string }[] = [];
  readonly requests: TirionRequest[] = [];
  checks: Record<string, string>[] = [{ name: "test", status: "COMPLETED", conclusion: "SUCCESS" }];
  gate: QualityGate["status"] = "passed";
  conditions: GateCondition[] = [];
  /** The checks on a head commit of a pull request. */
  checksOn: (head: string) => Record<string, string>[] = () => this.checks;
  /** The quality gate of a pull request, or of a branch, with this head commit. */
  gateOn: (head: string) => QualityGate["status"] = () => this.gate;
  conditionsOn: (head: string) => GateCondition[] = () => this.conditions;
  /** Called before SonarQube answers about an analysis. Can throw. `call` counts from 1. */
  onAnalysis: (call: number) => void = () => undefined;
  /** Replaces the wait for an analysis. By default, every commit is analysed at once. */
  waitForAnalysis: PipelineDeps["sonar"]["waitForAnalysis"] = (_target, commit) => Promise.resolve({ commit, date: "2026-12-18T20:00:00+0000" });
  /** What SonarQube says of a fixed issue. Each call of `issueStates` is in `confirmAsked`. */
  issueState: (key: string) => IssueState = () => "closed";
  readonly confirmAsked: string[][] = [];
  /** Hotspots of the analysed `main`, before the filter on touched lines. */
  hotspots: SonarHotspot[] = [];
  env: Record<string, string> = {};
  /** What Slack answers. */
  slack: () => Response | Promise<Response> = () => new Response("ok");
  /** What was posted to Slack: the text, and the blocks unless they were left out. */
  readonly slackPosts: { url: string; text: string; blocks?: unknown[] }[] = [];
  /** Draws the card. Unit tests must not draw. */
  toPng: SvgToPng = () => Promise.resolve(FAKE_PNG);
  /** What `gh repo view` says about the visibility, or the error it fails with. */
  visibility: string | Error = "PRIVATE";
  /** How often `gh repo view` was asked. */
  repoViews = 0;
  /** Shown in the report. */
  notice: string | undefined;
  /** Where the report's links point. */
  repoUrl: string | undefined;
  /** Called for every line of output and for some moments within a step. */
  onEvent: (event: string) => void = () => undefined;
  /** The planned ends that the run kept the machine awake until; no real program is started. */
  readonly awakeUntil: Date[] = [];
  awakeStops = 0;
  awakeMethod: KeepAwake["method"] = "windows";
  /** The lines that Tirion writes into `FUZZ_FILE`. */
  properties = "holds\n";
  /** Does the work in the worktree. `call` counts from 1. An answer to an objection changes nothing. */
  tirion: (request: TirionRequest, prompt: string, call: number) => TirionRun | Promise<TirionRun> = (request, prompt) => {
    if (isReviewPrompt(prompt)) return { ...DONE, finalText: "The objection is wrong." };
    if (isFuzzPrompt(prompt)) write(request.cwd, FUZZ_FILE, this.properties);
    else if (prompt.includes("kill the surviving mutants")) write(request.cwd, TEST_FILE, "kills\n");
    else write(request.cwd, SOURCE_FILE, read(request.cwd, SOURCE_FILE).replaceAll(" smell", ""));
    return DONE;
  };
  adapter: (dir: string) => RepoAdapter | undefined = (dir) => new FakeAdapter(dir);
  /** The model's agents. Without them, only the fixed rules decide. */
  agents: AgentRunner | undefined;
  /** The second agent. Without it, one is made from `agents`, if any. */
  reviewer: Reviewer | undefined;
  /** Opens the client of the SonarQube MCP server. */
  sonarMcp: (() => SonarMcp) | undefined;
  readonly #origin: string;
  readonly #stateFile: string;
  readonly #state: FakeState = { pulls: [], creates: 0, merges: 0, tirionCalls: [] };

  constructor(clone: string, origin: string) {
    this.clone = clone;
    this.#origin = origin;
    this.#stateFile = join(clone, ".nightaudit", "fakes.json");
    if (!existsSync(this.#stateFile)) return;
    this.#state = JSON.parse(readFileSync(this.#stateFile, "utf8")) as FakeState;
    this.gh.pulls.push(...this.#state.pulls);
  }

  get state(): Readonly<FakeState> {
    return this.#state;
  }

  get ledger(): LedgerView {
    return readLedger(join(this.clone, LEDGER_FILE));
  }

  /** One `nightaudit run` process. Fixed versions, so that no test starts `git` or `tirion` for them. */
  async run(options: CliOptions = {}): Promise<{ code: number; err: string[] }> {
    const err: string[] = [];
    const output = {
      out: (line: string) => {
        this.lines.push(line);
        this.onEvent(line);
      },
      err: (line: string) => err.push(line),
    };
    const services = {
      sonar: this.#sonar(),
      tirion: this.#runTirion,
      adapters: { detect: (dir: string) => this.adapter(dir) },
      ...(this.agents && { agents: this.agents }),
      ...(this.reviewer && { reviewer: this.reviewer }),
      ...(this.sonarMcp && { sonarMcp: this.sonarMcp }),
    };
    const overrides = {
      gh: this.#runGh,
      clock: this.clock,
      services,
      send: this.#send,
      toPng: this.toPng,
      provenance: WORLD_PROVENANCE,
      keepAwake: (until: Date): KeepAwake => {
        this.awakeUntil.push(until);
        const stop = (): void => {
          this.awakeStops += 1;
        };
        return this.awakeMethod === "none" ? { method: "none", reason: "no tool found", stop } : { method: this.awakeMethod, stop };
      },
      ...(this.notice !== undefined && { notice: this.notice }),
      ...(this.repoUrl !== undefined && { repoUrl: this.repoUrl }),
    };
    const code = await runRun(this.clone, this.env, options, output, overrides);
    return { code, err };
  }

  readonly #send = (async (url: string, { body }: { body: string }) => {
    this.slackPosts.push({ url, ...(JSON.parse(body) as { text: string; blocks?: unknown[] }) });
    return this.slack();
  }) as unknown as typeof fetch;

  /** The text of a file in a commit of origin, or nothing. */
  fileAt(commit: string, path: string): string {
    try {
      return execFileSync(findGit(), ["show", `${commit}:${path}`], { cwd: this.#origin, encoding: "utf8", timeout: 10_000, stdio: "pipe" });
    } catch {
      return "";
    }
  }

  #git(...args: string[]): string {
    return execFileSync(findGit(), args, { cwd: this.#origin, encoding: "utf8", timeout: 10_000 }).trim();
  }

  #save(): void {
    this.#state.pulls = this.gh.pulls;
    write(this.clone, ".nightaudit/fakes.json", JSON.stringify(this.#state));
  }

  /** What `collectFailure` needs, talking to the same fakes as a run. Nothing it uses has an effect. */
  failureDeps(): Pick<PipelineDeps, "pulls" | "sonar" | "log"> {
    const ledger = { once: () => Promise.reject(new Error("no effects here")) } as unknown as Pick<Ledger, "once">;
    return { pulls: new PullRequests(this.#runGh, "acme/shop", ledger), sonar: this.#sonar(), log: (line) => this.lines.push(line) };
  }

  /** The head of an open pull request follows its branch in origin, and the checks follow the head. */
  #followBranches(): void {
    for (const pull of this.gh.pulls.filter(({ state }) => state === "OPEN")) {
      try {
        pull.headRefOid = this.#git("rev-parse", "--verify", `refs/heads/${pull.headRefName}^{commit}`);
      } catch {
        continue;
      }
      pull.statusCheckRollup = this.checksOn(pull.headRefOid);
    }
  }

  #headOf(target: AnalysisTarget): string {
    if ("branch" in target) return this.#git("rev-parse", `refs/heads/${target.branch}`);
    return this.gh.pulls.find(({ number }) => number === target.pullRequest)?.headRefOid ?? "";
  }

  readonly #runGh = async (args: readonly string[]): Promise<string> => {
    if (args[0] === "repo") return this.#repoView(args);
    this.#followBranches();
    const reply = await this.gh.run(args);
    if (args[1] === "create") {
      this.#state.creates += 1;
      this.#followBranches();
    }
    const merged = args[1] === "merge" ? this.gh.pulls.find(({ number }) => String(number) === args[2]) : undefined;
    if (merged !== undefined) {
      this.#state.merges += 1;
      const identity = ["-c", "user.name=GitHub", "-c", "user.email=noreply@github.com"];
      const oid = this.#git(...identity, "commit-tree", `${merged.headRefOid}^{tree}`, "-p", "main", "-m", "squashed");
      this.#git("update-ref", "refs/heads/main", oid);
      merged.mergeCommit = { oid };
    }
    this.#save();
    this.onEvent(`gh ${args[1] ?? ""}`);
    return reply;
  };

  #repoView(args: readonly string[]): string {
    this.repoViews += 1;
    if (args.join(" ") !== "repo view acme/shop --json visibility") throw new Error(`unexpected gh ${args.join(" ")}`);
    if (this.visibility instanceof Error) throw this.visibility;
    return JSON.stringify({ visibility: this.visibility });
  }

  readonly #runTirion = async (request: TirionRequest): Promise<TirionRun> => {
    const prompt = readFileSync(request.promptFile, "utf8");
    this.requests.push(request);
    const kind = kindOf(prompt);
    this.#state.tirionCalls.push(kind);
    this.#save();
    this.onEvent(["repair", "review", "fuzz"].includes(kind) ? `tirion ${kind}` : "tirion");
    return this.tirion(request, prompt, this.#state.tirionCalls.length);
  };

  /** Each line of the analysed `main` with ` smell` has an issue. */
  #sonar(): PipelineDeps["sonar"] {
    return {
      // Async, so that an error of `onAnalysis` is a rejection.
      waitForAnalysis: async (target, commit, timeoutMs) => {
        this.analysed.push({ target, commit });
        this.onAnalysis(this.analysed.length);
        return await this.waitForAnalysis(target, commit, timeoutMs);
      },
      newIssues: (_target, touched = []) => {
        const source = this.#git("show", `main:${SOURCE_FILE}`).split("\n");
        const issues = source.flatMap((text, index): SonarIssue[] => {
          const lines = { start: index + 1, end: index + 1 };
          const isTouched = touched.some(({ ranges }) => ranges.some(({ start, end }) => start <= lines.start && lines.end <= end));
          if (!text.includes(" smell") || !isTouched) return [];
          return [{ key: "i1", rule: "typescript:S1", message: "Smells", severity: "MAJOR", type: "CODE_SMELL", path: SOURCE_FILE, lines, related: [] }];
        });
        return Promise.resolve(issues);
      },
      qualityGate: (target) => {
        const head = this.#headOf(target);
        return Promise.resolve({ status: this.gateOn(head), conditions: this.conditionsOn(head) });
      },
      issueStates: (keys) => {
        this.confirmAsked.push([...keys]);
        return Promise.resolve(new Map(keys.map((key) => [key, this.issueState(key)])));
      },
      newHotspots: (touched) => Promise.resolve(hotspotsOnTouchedLines(this.hotspots, touched)),
    };
  }
}
