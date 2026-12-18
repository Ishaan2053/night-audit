import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { main } from "../../src/cli/main.ts";
import type { CliOptions } from "../../src/cli/parser.ts";
import { runRetry } from "../../src/cli/retry.ts";
import type { FailureCause } from "../../src/ledger/entries.ts";
import { LEDGER_FILE, openLedger, type Ledger } from "../../src/ledger/ledger.ts";
import { buildReport } from "../../src/report/build.ts";
import { retryParkedByMachine } from "../../src/pipeline/auto-retry.ts";
import { finishedCommits, nightOf } from "../../src/report/night.ts";
import { BrokenInstall, CONFIG, DONE, FakeAdapter, isRepairPrompt, parked, SOURCE_FILE, TEST_FILE, World, write } from "../pipeline/world.ts";
import { TempFork } from "../replay/fork.ts";

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const MACHINE = { machine: true } as const;
const PIPELINE = fileURLToPath(new URL("../pipeline/pipeline-process.ts", import.meta.url));

let fork: TempFork;
let world: World;
beforeEach(() => {
  fork = new TempFork();
  fork.clone.write("nightaudit.yml", CONFIG);
  world = new World(fork.clone.dir, fork.origin);
});
afterEach(() => {
  fork.remove();
});

function merge(source: string): string {
  fork.pushToOrigin(SOURCE_FILE, source);
  return fork.clone.run("rev-parse", "HEAD");
}

async function run(options: CliOptions = {}): Promise<void> {
  expect(await world.run(options)).toEqual({ code: 0, err: [] });
}

function retry(argument: string | undefined, options: CliOptions = {}): { code: number; out: string; err: string } {
  const out: string[] = [];
  const err: string[] = [];
  const output = { out: (line: string) => out.push(line), err: (line: string) => err.push(line) };
  const code = runRetry(fork.clone.dir, { argument, options }, output, world.clock);
  return { code, out: out.join("\n"), err: err.join("\n") };
}

function breakInstalls(): void {
  world.adapter = (dir) => new BrokenInstall(dir);
}

function repairInstalls(): void {
  world.adapter = (dir) => new FakeAdapter(dir);
}

/** Writes a ledger by hand. */
function record(work: (ledger: Ledger) => void): void {
  const ledger = openLedger(join(fork.clone.dir, LEDGER_FILE), { now: () => world.clock.now() });
  try {
    work(ledger);
  } finally {
    ledger.close();
  }
}

/** A commit whose Fixer made these fixes, parked at the Gatekeeper. */
function parkAtGatekeeper(ledger: Ledger, sha: string, states: readonly string[], cause?: FailureCause): void {
  ledger.enqueue([sha]);
  ledger.begin(`${sha}:fixer`);
  ledger.complete(`${sha}:fixer`, { fixes: states.map((state) => ({ state })) });
  ledger.park(`${sha}:gatekeeper`, "failed", cause === undefined ? {} : { cause });
}

const A = "aaaaaaa1".padEnd(40, "0");
const B = "bbbbbbb1".padEnd(40, "0");

describe("a retried commit", () => {
  it("finishes in the next run, with one pull request and one merge", async () => {
    const sha = merge("weak\n");
    breakInstalls();
    await run();
    expect(world.ledger.parked()).toMatchObject([{ sha, stage: "mutator", cause: "machine" }]);

    expect(retry(sha.slice(0, 7).toUpperCase())).toMatchObject({ code: 0, out: expect.stringContaining("starts again at the mutator stage") as string });
    expect(world.ledger.queue()).toEqual([sha]);
    repairInstalls();
    await run();
    expect(world.ledger.parked()).toEqual([]);
    expect(world.ledger.status(`${sha}:gatekeeper`).state).toBe("done");
    expect(world.state).toMatchObject({ creates: 1, merges: 1 });
    const merges = world.ledger.entries().filter((entry) => entry.type === "effect" && entry.key.endsWith(":merge") && entry.state === "done");
    expect(merges).toHaveLength(1);
  });

  it("is in the report of the new night, once", async () => {
    merge("weak\n");
    breakInstalls();
    await run();
    await world.clock.sleep(DAY);
    retry(undefined, MACHINE);
    repairInstalls();
    await run();
    const entries = world.ledger.entries();
    expect([...finishedCommits(entries).values()].map(({ night }) => night)).toEqual(["2026-12-19"]);
    expect(buildReport(entries, "2026-12-19")).toMatchObject({ commits: [{}], pulls: [{ state: "merged" }], parked: [] });
    expect(buildReport(entries, "2026-12-18")).toMatchObject({ commits: [{}], pulls: [], parked: [{ stage: "mutator" }] });
    expect(fork.subjects().filter((subject) => subject.includes("report 2026-12-19"))).toHaveLength(1);
  });

  it.each([
    ["tests", "mutants", { creates: 1, merges: 0 }],
    ["SonarQube fix", "issues", { creates: 1, merges: 1 }],
  ])("asks Tirion only for the failed %s", async (_name, failed, before) => {
    const sha = merge("weak\nfine smell\n");
    const work = world.tirion;
    const jobOf = (prompt: string): string => (prompt.includes("kill the surviving mutants") ? "mutants" : "issues");
    world.tirion = (request, prompt, call) =>
      jobOf(prompt) === failed ? parked("permission_fail", "shell was refused") : work(request, prompt, call);
    await run();
    expect(world.ledger.parked()).toMatchObject([{ stage: "gatekeeper" }]);
    expect(world.state).toMatchObject(before);
    const [head] = world.gh.pulls.map(({ headRefOid }) => headRefOid);

    expect(retry(sha)).toMatchObject({ code: 0, out: expect.stringContaining("at the fixer stage") as string });
    world.tirion = work;
    const calls = world.state.tirionCalls.length;
    const sleeps = world.clock.sleeps.length;
    await run();
    expect(world.state.tirionCalls.slice(calls)).toEqual([failed]);
    expect(world.ledger.parked()).toEqual([]);
    expect(world.state).toMatchObject({ creates: 2, merges: 1 });
    expect(world.gh.pulls[0]?.headRefOid).toBe(head);
    // The Gatekeeper did not wait for a commit that nobody pushed.
    expect(world.clock.sleeps).toHaveLength(sleeps);
  });

  it("keeps the finished fix when the other one fails again", async () => {
    const sha = merge("weak\nfine smell\n");
    const work = world.tirion;
    world.tirion = (request, prompt, call) =>
      prompt.includes("kill the surviving mutants") ? parked("permission_fail", "shell was refused") : work(request, prompt, call);
    await run();
    retry(sha);
    world.tirion = () => parked("connection-lost", "no answer");
    await run();
    expect(world.ledger.status(`${sha}:fixer`)).toMatchObject({
      result: { fixes: [{ source: "mutator", state: "parked", cause: "machine" }, { source: "analyst", state: "ready" }] },
    });
    expect(world.ledger.parked()).toMatchObject([{ stage: "gatekeeper", cause: "machine" }]);

    expect(retry(undefined, MACHINE).out).toContain("at the fixer stage");
    world.tirion = work;
    await run();
    expect(world.ledger.parked()).toEqual([]);
    expect(world.state).toMatchObject({ creates: 2, merges: 1 });
  });

  it("is audited after an interrupted batch that contains it", async () => {
    merge("fine\n");
    await run();
    const first = merge("fine\nweak\n");
    const second = merge("fine\nweak\nfine\n");
    const killAt = `${second.slice(0, 7)} analyst: started`;
    const child = spawn(process.execPath, [PIPELINE, fork.clone.dir, fork.origin, killAt, "broken-install"], { stdio: "ignore", timeout: 60_000 });
    expect((await once(child, "exit"))[1]).toBe("SIGKILL");
    world = new World(fork.clone.dir, fork.origin);
    expect(world.ledger.parked()).toMatchObject([{ sha: first, stage: "mutator" }]);

    expect(retry(first).code).toBe(0);
    await run();
    expect(world.lines[0]).toContain("continuing the interrupted run");
    expect([world.ledger.parked(), world.ledger.queue()]).toEqual([[], []]);
    expect(world.state).toMatchObject({ creates: 1, merges: 1 });
    const reporters = [`batch-${first}:reporter`, `batch-${first}-r2:reporter`] as const;
    expect(reporters.map((key) => world.ledger.status(key).state)).toEqual(["done", "done"]);
  });

  it("is not started when the time is up", async () => {
    merge("fine\n");
    await run();
    const first = merge("fine\nweak\n");
    const second = merge("fine\nweak\nweak\n");
    breakInstalls();
    await run();
    expect(retry(undefined, MACHINE).code).toBe(0);
    repairInstalls();
    world.tirion = async ({ cwd }) => {
      await world.clock.sleep(20 * MINUTE);
      write(cwd, TEST_FILE, "kills\n");
      return DONE;
    };
    await run({ hours: "0.25" });
    expect(world.ledger.status(`${first}:gatekeeper`).state).toBe("done");
    expect(world.ledger.queue()).toEqual([second]);
    expect(world.ledger.status(`${second}:mutator`).state).toBe("none");
  });

  it("pushes the fix that the Fixer made again to the same pull request, and the Gatekeeper judges the new head", async () => {
    const sha = merge("fine smell\n");
    const isAgain = (head: string): boolean => world.fileAt(head, SOURCE_FILE).includes("again");
    world.checksOn = (head) => [{ name: "test", status: "COMPLETED", conclusion: isAgain(head) ? "SUCCESS" : "FAILURE" }];
    const work = world.tirion;
    // The one repair is refused, so the first head stays red.
    world.tirion = (request, prompt, call) => (isRepairPrompt(prompt) ? parked("failed", "cannot repair") : work(request, prompt, call));
    await run();
    expect(world.ledger.parked()).toMatchObject([{ sha, stage: "gatekeeper" }]);
    const old = world.gh.pulls[0]?.headRefOid ?? "";

    // The Fixer gave the pushed fix up, so a retry starts at the Fixer and makes it again.
    record((ledger) => {
      const result = ledger.status(`${sha}:fixer`);
      if (result.state !== "done") throw new Error("the Fixer is not done");
      ledger.retry(sha, "fixer");
      ledger.begin(`${sha}:fixer`);
      const fixes = (result.result as { fixes: { source: string }[] }).fixes.map((fix) =>
        fix.source === "analyst" ? { source: "analyst", state: "parked", reason: "given up" } : fix,
      );
      ledger.complete(`${sha}:fixer`, { ...(result.result as object), fixes });
      ledger.park(`${sha}:gatekeeper`, "given up");
    });
    expect(retry(sha).out).toContain("at the fixer stage");
    world.tirion = (request, prompt, call) => {
      write(request.cwd, SOURCE_FILE, "fine again\n");
      return work(request, prompt, call);
    };
    const calls = world.state.tirionCalls.length;
    await run();

    expect(world.ledger.parked()).toEqual([]);
    expect(world.ledger.status(`${sha}:gatekeeper`).state).toBe("done");
    expect(world.state.tirionCalls.slice(calls)).toEqual(["issues"]);
    expect(world.state.creates).toBe(1);
    const [pull, ...others] = world.gh.pulls;
    expect(others).toEqual([]);
    const head = pull?.headRefOid ?? "";
    expect(head).not.toBe(old);
    expect(isAgain(head)).toBe(true);
    expect(pull?.comments.map(({ body }) => body.split("\n")[0])).toContain(`Night Audit retried this fix: new head ${head.slice(0, 7)}.`);
    expect(world.ledger.effectStatus(`${sha}:analyst:push:${head.slice(0, 7)}`)).toMatchObject({ state: "done", result: { head } });
  });
});

describe("the automatic retry at the start of a run", () => {
  const RETRYING = /retrying 1 commit parked for a machine reason: /;
  const retryLines = (): string[] => world.lines.filter((line) => RETRYING.test(line));

  it("puts a machine-parked commit back once at the next start, and not at a third", async () => {
    const sha = merge("weak\n");
    breakInstalls();
    await run();
    expect(world.ledger.parked()).toMatchObject([{ sha, cause: "machine" }]);
    expect(retryLines()).toEqual([]);

    await run();
    expect(retryLines()).toEqual([expect.stringContaining(`: ${sha.slice(0, 7)}`)]);
    expect(world.ledger.parked()).toMatchObject([{ sha, cause: "machine" }]);

    await run();
    expect(retryLines()).toHaveLength(1);
    const retries = world.ledger.entries().filter((entry) => entry.type === "retry");
    expect(retries).toHaveLength(1);
    const night = nightOf(world.clock.now());
    expect(world.ledger.effectStatus(`${night}:${sha}:auto-retry`).state).toBe("done");
    expect(buildReport(world.ledger.entries(), night)).toMatchObject({ autoRetried: 1 });
  });

  it("finishes a commit whose machine is repaired before the next start", async () => {
    const sha = merge("weak\n");
    breakInstalls();
    await run();
    repairInstalls();
    await run();
    expect(world.ledger.parked()).toEqual([]);
    expect(world.ledger.status(`${sha}:gatekeeper`).state).toBe("done");
    expect(world.state).toMatchObject({ creates: 1, merges: 1 });
  });

  it("leaves a commit parked for its own reason", async () => {
    merge("weak\n");
    world.tirion = () => parked("permission_fail", "shell was refused");
    await run();
    expect(world.ledger.parked()).toMatchObject([{ stage: "gatekeeper", cause: "commit" }]);
    await run();
    expect(retryLines()).toEqual([]);
    expect(world.ledger.entries().filter((entry) => entry.type === "retry")).toEqual([]);
  });

  it("does not retry a machine-parked commit of the night before", async () => {
    merge("weak\n");
    breakInstalls();
    await run();
    await world.clock.sleep(DAY);
    await run();
    expect(retryLines()).toEqual([]);
    expect(world.ledger.parked()).toMatchObject([{ cause: "machine" }]);
  });

  it.each([
    ["a suspected bug", ["suspected-bug"], "failed"],
    ["a refusal of the model provider", ["ready"], "the model provider has refused since 2026-12-18T20:00:00.000Z: weekly limit"],
  ])("never retries a commit with %s", async (_name, states, reason) => {
    record((ledger) => {
      parkAtGatekeeper(ledger, A, states, "machine");
      ledger.retry(A, "gatekeeper");
      ledger.park(`${A}:gatekeeper`, reason, { cause: "machine" });
    });
    const lines: string[] = [];
    const ledger = openLedger(join(fork.clone.dir, LEDGER_FILE), { now: () => world.clock.now() });
    try {
      expect(await retryParkedByMachine({ ledger, night: nightOf(world.clock.now()), log: (line) => lines.push(line) })).toEqual([]);
    } finally {
      ledger.close();
    }
    expect(lines).toEqual([]);
    expect(world.ledger.parked()).toMatchObject([{ sha: A }]);
  });
});

describe("nightaudit retry", () => {
  it("refuses an unknown, an ambiguous and a short SHA", () => {
    const twin = "aaaaaaa2".padEnd(40, "0");
    record((ledger) => {
      for (const sha of [A, twin]) parkAtGatekeeper(ledger, sha, []);
    });
    expect(retry("ccccccc")).toMatchObject({ code: 1, err: expect.stringContaining("no audited commit starts with ccccccc") as string });
    expect(retry("aaaaaaa")).toMatchObject({ code: 1, err: expect.stringContaining("2 commits start with aaaaaaa") as string });
    expect(retry("aaaaaa")).toMatchObject({ code: 2, err: expect.stringContaining("at least 7 characters") as string });
    expect(world.ledger.queue()).toEqual([]);
    expect(retry("aaaaaaa1").code).toBe(0);
    expect(world.ledger.queue()).toEqual([A]);
  });

  it("refuses a commit that is not parked", () => {
    record((ledger) => {
      ledger.enqueue([A, B]);
      ledger.begin(`${A}:gatekeeper`);
      ledger.complete(`${A}:gatekeeper`, { pulls: [] });
    });
    expect(retry(A)).toMatchObject({ code: 1, err: expect.stringContaining("not parked: it is finished") as string });
    expect(retry(B)).toMatchObject({ code: 1, err: expect.stringContaining("still in the queue") as string });
  });

  it("leaves a suspected bug to a person", () => {
    record((ledger) => {
      parkAtGatekeeper(ledger, A, ["suspected-bug", "parked"], "machine");
      parkAtGatekeeper(ledger, B, ["ready"], "machine");
    });
    expect(retry(A)).toMatchObject({ code: 1, err: expect.stringContaining("suspected bug") as string });
    const { code, out } = retry(undefined, MACHINE);
    expect(code).toBe(0);
    expect(out).toContain("aaaaaaa: skipped, it has a suspected bug");
    expect(out).toContain("bbbbbbb: back in the queue, starts again at the gatekeeper stage");
    expect(world.ledger.queue()).toEqual([B]);
    expect(retry(undefined, MACHINE)).toMatchObject({ code: 0, out: expect.stringContaining("nothing to retry") as string });
  });

  it("takes only commits of the machine with --machine; others and old entries need the SHA", () => {
    record((ledger) => {
      parkAtGatekeeper(ledger, A, ["ready"]);
      parkAtGatekeeper(ledger, B, ["parked"], "commit");
      ledger.park(`batch-${A}:reporter`, "disk full", { cause: "machine" });
    });
    expect(retry(undefined, MACHINE)).toMatchObject({ code: 0, out: expect.stringMatching(/^nothing to retry/) as string });
    expect(world.ledger.queue()).toEqual([]);
    expect([retry(A).code, retry(B).code]).toEqual([0, 0]);
    expect(world.ledger.entries().filter(({ type }) => type === "retry")).toMatchObject([
      { sha: A, from: "gatekeeper" },
      { sha: B, from: "fixer" },
    ]);
  });

  it("refuses while a run is alive", () => {
    record((ledger) => {
      parkAtGatekeeper(ledger, A, [], "machine");
      expect(retry(A)).toMatchObject({ code: 1, out: "", err: expect.stringContaining("is using the ledger") as string });
    });
    expect(world.ledger.queue()).toEqual([]);
  });

  it("does not create a ledger", () => {
    expect(retry(A)).toMatchObject({ code: 1, err: expect.stringContaining("is missing") as string });
    expect(existsSync(join(fork.clone.dir, LEDGER_FILE))).toBe(false);
  });

  it.each([
    ["nothing", []],
    ["both", [A, "--machine"]],
    ["two commits", [A, B]],
  ])("needs a SHA or --machine, not %s", async (_name, args) => {
    const err: string[] = [];
    const output = { out: () => undefined, err: (line: string) => err.push(line) };
    expect(await main(["retry", ...args], output, { cwd: fork.clone.dir, env: {} })).toBe(2);
    expect(err[0]).toContain("retry: ");
  });
});
