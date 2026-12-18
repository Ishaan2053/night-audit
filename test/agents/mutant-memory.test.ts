import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FileMemoryStore } from "@future-agi/omega-core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Mutant } from "../../src/adapters/types.ts";
import { memoryKey, openMutantMemory, type MutantMemory } from "../../src/agents/mutant-memory.ts";
import { FakeClock } from "../replay/fork.ts";

const DAY = 24 * 60 * 60_000;
const LINES = Array.from({ length: 30 }, (_, index) => `line ${String(index + 1)}`);
const SOURCE = LINES.join("\n");
const MUTANT: Mutant = { file: "src/a.ts", line: 10, mutator: "Regex", status: "survived", replacement: "/x/", killedBy: [] };

let dir: string;
let file: string;
let clock: FakeClock;
let lines: string[];
let memory: MutantMemory;

function open(): MutantMemory {
  return openMutantMemory({ file, repo: "acme/shop", clock, log: (line) => lines.push(line) });
}

async function records(): Promise<{ metadata?: Record<string, unknown> }[]> {
  return new FileMemoryStore(file, { encryption: false, embedder: null }).list("workspace");
}

beforeEach(() => {
  dir = mkdtempSync(join(realpathSync(tmpdir()), "nightaudit-memory-test-"));
  file = join(dir, "memory.json");
  clock = new FakeClock();
  lines = [];
  memory = open();
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("memoryKey", () => {
  it("ignores trailing spaces and the line number", () => {
    const moved = [...Array.from({ length: 20 }, () => "new"), ...LINES.map((line) => `${line}  `)].join("\n");
    expect(memoryKey({ ...MUTANT, line: 30 }, moved)).toBe(memoryKey(MUTANT, SOURCE));
  });

  it.each([
    ["a line before", 4],
    ["a line after", 14],
  ])("changes with %s", (_name, index) => {
    const changed = LINES.with(index, "changed").join("\n");
    expect(memoryKey(MUTANT, changed)).not.toBe(memoryKey(MUTANT, SOURCE));
  });

  it("does not change with a line further away", () => {
    expect(memoryKey(MUTANT, LINES.with(3, "changed").join("\n"))).toBe(memoryKey(MUTANT, SOURCE));
  });
});

describe("openMutantMemory", () => {
  it("finds a remembered mutant in code that moved by 20 lines", async () => {
    await memory.remember(MUTANT, SOURCE, "c1");
    const moved = [...Array.from({ length: 20 }, () => "new"), ...LINES].join("\n");
    expect(await open().find({ ...MUTANT, line: 30 }, moved)).toEqual({ key: memoryKey(MUTANT, SOURCE), firstSeen: "2026-12-18T20:00:00.000Z" });
  });

  it("does not find it after a neighbouring line changed", async () => {
    await memory.remember(MUTANT, SOURCE, "c1");
    expect(await memory.find(MUTANT, LINES.with(10, "changed").join("\n"))).toBeUndefined();
  });

  it("keeps one record, with the first time and the last commit", async () => {
    await memory.remember(MUTANT, SOURCE, "c1");
    await clock.sleep(DAY);
    await memory.remember(MUTANT, SOURCE, "c2");
    expect((await records()).map(({ metadata }) => metadata)).toEqual([
      { key: memoryKey(MUTANT, SOURCE), file: "src/a.ts", firstSeen: "2026-12-18T20:00:00.000Z", lastSeen: "2026-12-19T20:00:00.000Z", commit: "c2" },
    ]);
  });

  it("forgets a mutant", async () => {
    await memory.remember(MUTANT, SOURCE, "c1");
    await memory.forget(MUTANT, SOURCE);
    expect(await memory.find(MUTANT, SOURCE)).toBeUndefined();
    expect(await records()).toEqual([]);
  });

  it("ignores and deletes a record 30 days after it was first seen", async () => {
    await memory.remember(MUTANT, SOURCE, "c1");
    await clock.sleep(29 * DAY);
    await memory.remember(MUTANT, SOURCE, "c2");
    expect(await memory.find(MUTANT, SOURCE)).toBeDefined();
    await clock.sleep(DAY);
    expect(await memory.find(MUTANT, SOURCE)).toBeUndefined();
    expect(await records()).toEqual([]);
  });

  it("does not see the records of another repository", async () => {
    await openMutantMemory({ file, repo: "acme/other", clock, log: () => undefined }).remember(MUTANT, SOURCE, "c1");
    expect(await memory.find(MUTANT, SOURCE)).toBeUndefined();
  });

  it("logs a damaged file once, goes on without memory and leaves the file alone", async () => {
    writeFileSync(file, "{damaged");
    expect(await memory.find(MUTANT, SOURCE)).toBeUndefined();
    await memory.remember(MUTANT, SOURCE, "c1");
    await memory.forget(MUTANT, SOURCE);
    expect(lines).toEqual([expect.stringContaining("the memory of tried mutants is not used")]);
    expect(readFileSync(file, "utf8")).toBe("{damaged");
  });
});
