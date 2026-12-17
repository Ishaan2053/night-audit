import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { CliOptions } from "../../src/cli/parser.ts";
import { parseReplayOptions, runReplay } from "../../src/cli/replay.ts";
import { openLedger } from "../../src/ledger/ledger.ts";
import { REPLAY_LEDGER_FILE } from "../../src/replay/replay.ts";
import { FakeClock, TempFork } from "../replay/fork.ts";

describe("parseReplayOptions", () => {
  it.each([
    [{ count: "3", interval: "90s" }, { count: 3, intervalMs: 90_000, source: {} }],
    [{ count: "18" }, { count: 18, intervalMs: 1_200_000, source: {} }],
    [
      { once: true, upstream: "up/main", from: "abc" },
      { count: 1, intervalMs: 1_200_000, source: { upstream: "up/main", from: "abc" } },
    ],
  ] as [CliOptions, unknown][])("reads %j", (options, expected) => {
    expect(parseReplayOptions(options)).toEqual(expected);
  });

  it.each([
    [{}, "--count <n> or --once"],
    [{ count: "0" }, "--count must be"],
    [{ count: "2.5" }, "--count must be"],
    [{ count: "1", interval: "20" }, "--interval must be"],
    [{ count: "1", interval: "0m" }, "--interval must be"],
    [{ count: "1", interval: "25h" }, "--interval must be"],
    [{ once: true, count: "1" }, "cannot be combined"],
    [{ once: true, interval: "1m" }, "cannot be combined"],
  ] as [CliOptions, string][])("rejects %j", (options, message) => {
    expect(() => parseReplayOptions(options)).toThrow(message);
  });
});

describe("runReplay", () => {
  let fork: TempFork;
  beforeEach(() => {
    fork = new TempFork();
  });
  afterEach(() => {
    fork.remove();
  });

  async function run(options: CliOptions) {
    const out: string[] = [];
    const err: string[] = [];
    const output = { out: (line: string) => out.push(line), err: (line: string) => err.push(line) };
    const code = await runReplay(fork.clone.dir, {}, options, output, new FakeClock());
    return { code, out: out.join("\n"), err: err.join("\n") };
  }

  function writeConfig(): void {
    const sonar = "sonar:\n  organization: jane\n  projectKey: jane_fork\n";
    fork.clone.write("nightaudit.yml", `repo: jane/fork\n${sonar}`);
  }

  it("applies a single commit with --once and reports when upstream runs out", async () => {
    writeConfig();
    fork.addUpstream("b");
    const first = await run({ once: true, upstream: "upstream/main", from: fork.base });
    expect(first).toMatchObject({ code: 0, err: "" });
    expect(first.out).toContain(": add b");
    expect(first.out).toContain("2026-12-18T20:00:00.000Z done: 1 replayed, 0 skipped");
    expect((await run({ once: true })).out).toContain("no more commits");
    expect(fork.subjects()).toEqual(["base", "add b"]);
  });

  it("fails with a message when it cannot run", async () => {
    expect(await run({ once: true })).toMatchObject({ code: 1, err: expect.stringContaining("file not found") as string });
    writeConfig();
    expect(await run({ once: true })).toMatchObject({ code: 1, err: expect.stringContaining("--upstream") as string });
    const ledger = openLedger(join(fork.clone.dir, REPLAY_LEDGER_FILE));
    expect(await run({ once: true })).toMatchObject({ code: 1, err: expect.stringContaining("Another Night Audit") as string });
    ledger.close();
  });
});
