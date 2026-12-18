import { spawn } from "node:child_process";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { TempFork } from "../replay/fork.ts";
import { BrokenInstall, CONFIG, SOURCE_FILE, TEST_FILE, World } from "./world.ts";

const PROGRAM = fileURLToPath(new URL("pipeline-process.ts", import.meta.url));

/** Starts a run in its own process and returns the signal that ended it. */
async function runAndKill(fork: TempFork, event: string, ...faults: string[]): Promise<NodeJS.Signals | null> {
  const child = spawn(process.execPath, [PROGRAM, fork.clone.dir, fork.origin, event, ...faults], { stdio: "ignore", timeout: 60_000 });
  const [, signal] = (await once(child, "exit")) as [number | null, NodeJS.Signals | null];
  return signal;
}

async function withFork(work: (fork: TempFork, sha: string) => Promise<void>): Promise<void> {
  const fork = new TempFork();
  try {
    fork.clone.write("nightaudit.yml", CONFIG);
    // A weak line for the Mutator and a smell for the Analyst, so that both make a pull request.
    fork.pushToOrigin(SOURCE_FILE, "weak\nfine smell\n");
    await work(fork, fork.clone.run("rev-parse", "HEAD"));
  } finally {
    fork.remove();
  }
}

/** Everything happened exactly once, however often the process was started. */
function expectFinishedOnce(world: World, fork: TempFork, sha: string): void {
  const { ledger, state } = world;
  expect(ledger.parked()).toEqual([]);
  expect(ledger.queue()).toEqual([]);
  expect(ledger.lastAuditedSha()).toBe(sha);
  expect(state).toMatchObject({ creates: 2, merges: 1 });
  expect(world.gh.pulls.map(({ headRefName, state: pull }) => [headRefName, pull])).toEqual([
    [`nightaudit/${sha.slice(0, 7)}-mutator`, "MERGED"],
    [`nightaudit/${sha.slice(0, 7)}-analyst`, "OPEN"],
  ]);
  const finished = ledger.entries().flatMap((entry) => ("state" in entry && entry.state === "done" ? [entry.key] : []));
  expect(new Set(finished).size).toBe(finished.length);
  expect(fork.clone.run("--git-dir", fork.origin, "show", `main:${TEST_FILE}`)).toBe("kills");
  expect(fork.clone.run("worktree", "list").split("\n")).toHaveLength(1);
}

const STARTS = ["analyst: started", "mutator: started", "fixer: started", "gatekeeper: started", "reporter: started"];
const ENDS = ["intake: done", "analyst: done", "mutator: done", "fixer: done", "gatekeeper: done", "reporter: done"];
const INSIDE = ["tirion", "gh create", "gh merge"];

describe("a killed run", { timeout: 120_000 }, () => {
  it.each([...STARTS, ...INSIDE])("killed at \"%s\" continues without repeating an effect", async (event) => {
    await withFork(async (fork, sha) => {
      expect(await runAndKill(fork, event)).toBe("SIGKILL");
      const world = new World(fork.clone.dir, fork.origin);
      expect(await world.run()).toEqual({ code: 0, err: [] });
      expect(world.lines[0]).toContain("continuing the interrupted run");
      expectFinishedOnce(world, fork, sha);
    });
  });

  it("is killed in the property tests and does the Fixer again, with nothing twice on GitHub", async () => {
    await withFork(async (fork, sha) => {
      fork.clone.write("nightaudit.yml", `${CONFIG}fuzz:\n  enabled: true\n`);
      expect(await runAndKill(fork, "tirion fuzz")).toBe("SIGKILL");
      const world = new World(fork.clone.dir, fork.origin);
      expect(world.ledger.status(`${sha}:fixer`).state).toBe("started");
      expect(await world.run()).toEqual({ code: 0, err: [] });
      expectFinishedOnce(world, fork, sha);
      expect(world.state.tirionCalls).toEqual(["mutants", "issues", "fuzz", "mutants", "issues", "fuzz"]);
      expect(world.ledger.status(`${sha}:fixer`)).toMatchObject({
        result: { fixes: [{ source: "mutator" }, { source: "analyst" }, { source: "fuzzer", state: "none", reason: "1 property held" }] },
      });
    });
  });

  it("keeps the count of retries when it is killed during a wait", async () => {
    await withFork(async (fork, sha) => {
      expect(await runAndKill(fork, "trying again in 5 min", "broken-install")).toBe("SIGKILL");
      const world = new World(fork.clone.dir, fork.origin);
      expect(world.ledger.status(`${sha}:mutator`).state).toBe("retrying");
      world.adapter = (dir) => new BrokenInstall(dir);
      expect((await world.run()).code).toBe(0);
      // Two waits were before the kill, so only the third is left.
      expect(world.clock.sleeps).toEqual([15 * 60_000]);
      const states = world.ledger.entries().flatMap((entry) => (entry.type === "step" && entry.key === `${sha}:mutator` ? [entry.state] : []));
      expect(states).toEqual(["started", "retrying", "started", "retrying", "started", "retrying", "started", "parked"]);
      expect(world.ledger.parked()).toMatchObject([{ stage: "mutator", cause: "machine" }]);
    });
  });

  it("finishes when it is killed between every pair of stages in turn", async () => {
    await withFork(async (fork, sha) => {
      for (const event of ENDS) expect(await runAndKill(fork, event)).toBe("SIGKILL");
      const world = new World(fork.clone.dir, fork.origin);
      expect((await world.run()).code).toBe(0);
      expectFinishedOnce(world, fork, sha);
      // Finished stages did not run again.
      expect(world.state.tirionCalls).toEqual(["mutants", "issues"]);
    });
  });
});
