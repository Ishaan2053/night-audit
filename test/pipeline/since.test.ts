import { existsSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { LEDGER_FILE } from "../../src/ledger/ledger.ts";
import { TempFork } from "../replay/fork.ts";
import { CONFIG, SOURCE_FILE, World } from "./world.ts";

const FINISHED = { code: 0, err: [] };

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

/** Someone merges a commit that sets a file. Returns its SHA. */
function merge(source: string, path = SOURCE_FILE): string {
  fork.pushToOrigin(path, source);
  return fork.clone.run("rev-parse", "HEAD");
}

function mergeThree(): [string, string, string] {
  return [merge("one\n"), merge("one\ntwo\n"), merge("one\ntwo\nthree\n")];
}

function queued(): string[] {
  return world.ledger.entries().flatMap((entry) => (entry.type === "queued" ? [entry.sha] : []));
}

/** The commits whose last stage is done, in the order in which that happened. */
function audited(): string[] {
  return world.ledger.entries().flatMap((entry) =>
    entry.type === "step" && entry.state === "done" && entry.key.endsWith(":gatekeeper") ? [entry.key.split(":")[0] ?? ""] : [],
  );
}

async function expectNothingMerged(since: string): Promise<void> {
  const before = queued();
  world.lines.length = 0;
  expect(await world.run({ since })).toEqual(FINISHED);
  expect(world.lines).toContainEqual(expect.stringContaining("nothing merged, nothing to audit"));
  expect(queued()).toEqual(before);
}

describe("nightaudit run --since", () => {
  it("audits every commit after the given one, oldest first, and only once", async () => {
    const [first, second, third] = mergeThree();
    expect(await world.run({ since: first })).toEqual(FINISHED);
    expect(audited()).toEqual([second, third]);
    await expectNothingMerged(first);
    expect(audited()).toEqual([second, third]);
  });

  it.each([
    ["a short SHA", (sha: string) => sha.slice(0, 8)],
    ["a tag", (sha: string) => {
      fork.clone.run("tag", "-a", "v1", "-m", "v1", sha);
      return "v1";
    }],
  ])("takes %s", async (_name, revision) => {
    const [first, second, third] = mergeThree();
    expect(await world.run({ since: revision(first) })).toEqual(FINISHED);
    expect(audited()).toEqual([second, third]);
  });

  it("adds only the missing commits to an existing ledger, and the next normal run goes on", async () => {
    const [first, second, third] = mergeThree();
    expect(await world.run()).toEqual(FINISHED);
    expect(audited()).toEqual([third]);
    expect(await world.run({ since: first })).toEqual(FINISHED);
    expect(audited()).toEqual([third, second]);
    const fourth = merge("four\n");
    expect(await world.run()).toEqual(FINISHED);
    expect(audited()).toEqual([third, second, fourth]);
    expect(queued()).toEqual([third, second, fourth]);
  });

  it("audits nothing after the newest commit, also with an empty ledger", async () => {
    const [, , third] = mergeThree();
    await expectNothingMerged(third);
    expect(queued()).toEqual([]);
  });

  it("looks again at every poll", async () => {
    const [first, second, third] = mergeThree();
    let fourth = "";
    world.clock.onSleep = () => {
      if (fourth === "") fourth = merge("four\n");
    };
    expect(await world.run({ since: first, hours: "0.5" })).toEqual(FINISHED);
    expect(audited()).toEqual([second, third, fourth]);
    expect(queued()).toEqual([second, third, fourth]);
  });

  it.each([
    ["a commit that is not on main", () => fork.clone.run("commit-tree", "HEAD^{tree}", "-p", "HEAD~1", "-m", "elsewhere")],
    ["a commit without a common history", () => fork.clone.run("commit-tree", "HEAD^{tree}", "-m", "unrelated")],
    ["an unknown commit", () => "0123456789abcdef0123456789abcdef01234567"],
    ["something like an option", () => "--all"],
  ])("refuses %s", async (_name, create) => {
    mergeThree();
    const since = create();
    expect(await world.run({ since })).toEqual({ code: 1, err: [`nightaudit run: ${since} is not a commit of main`] });
    expect(queued()).toEqual([]);
  });

  it("skips report commits and its own merges", async () => {
    const weak = merge("weak\n");
    expect(await world.run()).toEqual(FINISHED);
    expect(world.state.merges).toBe(1);
    merge("# Someone's copy of a report\n", "reports/2026-12-01.md");
    const last = merge("weak\nfine\n");
    expect(fork.subjects()).toContain("squashed");
    expect(await world.run({ since: fork.base })).toEqual(FINISHED);
    expect(queued()).toEqual([weak, last]);
  });

  it.each(["", "  "])("needs a value, not %j", async (since) => {
    expect(await world.run({ since })).toEqual({ code: 2, err: ["nightaudit run: --since needs a commit"] });
    expect(existsSync(join(fork.clone.dir, LEDGER_FILE))).toBe(false);
  });
});
