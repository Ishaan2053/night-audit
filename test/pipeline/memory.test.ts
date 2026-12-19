import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MEMORY_FILE } from "../../src/agents/mutant-memory.ts";
import type { FixerResult, MutatorResult } from "../../src/pipeline/types.ts";
import { TempFork } from "../replay/fork.ts";
import { CONFIG, DONE, SOURCE_FILE, World } from "./world.ts";

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

let fork: TempFork;
let world: World;

function configure(extra = ""): void {
  fork.clone.write("nightaudit.yml", `${CONFIG}${extra}`);
  world = new World(fork.clone.dir, fork.origin);
}

beforeEach(() => {
  fork = new TempFork();
  configure();
});
afterEach(() => {
  fork.remove();
});

/** Merges the source and audits it on the night after the last one. Returns the commit. */
async function night(source: string): Promise<string> {
  await world.clock.sleep(DAY);
  fork.pushToOrigin(SOURCE_FILE, source);
  const sha = fork.clone.run("rev-parse", "HEAD");
  expect(await world.run()).toEqual({ code: 0, err: [] });
  return sha;
}

function result<S extends "mutator" | "fixer">(sha: string, stage: S): S extends "mutator" ? MutatorResult : FixerResult {
  const status = world.ledger.status(`${sha}:${stage}`);
  if (status.state !== "done") throw new Error(`the ${stage} stage did not finish`);
  return status.result as unknown as S extends "mutator" ? MutatorResult : FixerResult;
}

function report(day: string): string {
  return fork.clone.run("show", `nightaudit/report:reports/${day}.md`);
}

describe("the memory of tried mutants", () => {
  it("starts no Tirion for a survivor of an earlier night, and still reports it", async () => {
    await night("hard\n");
    expect(world.requests).toHaveLength(2);
    // The line changes, its text without trailing spaces does not.
    const sha = await night("hard  \n");
    expect(world.requests).toHaveLength(2);
    expect(result(sha, "mutator").counts.survived).toBe(1);
    const fixer = result(sha, "fixer");
    expect(fixer.fixes[0]).toEqual({ source: "mutator", state: "none", reason: "1 mutants unkilled, skipped: tried on an earlier night" });
    expect(fixer.remembered).toEqual([{ key: expect.any(String) as string, firstSeen: "2026-12-19T20:00:00.000Z" }]);
    expect(report("2026-12-20")).toContain("Tirion could not kill it on an earlier night, first on 2026-12-19, and did not try again");
  });

  it("reports the same survivors without memory, and tries them again", async () => {
    configure("agents:\n  remember: false\n");
    await night("hard\n");
    const sha = await night("hard  \n");
    expect(world.requests).toHaveLength(4);
    expect(result(sha, "mutator").counts.survived).toBe(1);
    expect(result(sha, "fixer")).not.toHaveProperty("remembered");
    expect(report("2026-12-20")).toContain(`${SOURCE_FILE}:1`);
    expect(report("2026-12-20")).not.toContain("on an earlier night");
    expect(report("2026-12-20")).toContain("Tirion tried 2 times and could not kill it");
    expect(existsSync(join(fork.clone.dir, MEMORY_FILE))).toBe(false);
  });

  it("remembers nothing when the job stopped early", async () => {
    world.tirion = async () => {
      await world.clock.sleep(26 * MINUTE);
      return DONE;
    };
    await night("hard\n");
    expect(world.requests).toHaveLength(1);
    world.tirion = () => DONE;
    await night("hard  \n");
    expect(world.requests).toHaveLength(3);
  });

  it("goes on without memory when its file is damaged, and leaves the file alone", async () => {
    mkdirSync(join(fork.clone.dir, ".nightaudit"), { recursive: true });
    writeFileSync(join(fork.clone.dir, MEMORY_FILE), "{damaged");
    await night("hard\n");
    await night("hard  \n");
    expect(world.requests).toHaveLength(4);
    expect(world.lines.filter((line) => line.includes("the memory of tried mutants is not used"))).toHaveLength(2);
    expect(readFileSync(join(fork.clone.dir, MEMORY_FILE), "utf8")).toBe("{damaged");
  });
});
