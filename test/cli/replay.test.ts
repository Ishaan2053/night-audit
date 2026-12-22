import { existsSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { CliOptions } from "../../src/cli/parser.ts";
import { parsePlanOptions, parseReplayOptions, runReplay } from "../../src/cli/replay.ts";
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
    [
      { count: "2", "skip-unscoped": true },
      { count: 2, intervalMs: 1_200_000, source: {}, skipUnscoped: true },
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

describe("parsePlanOptions", () => {
  it("reads the source and the interval, which defaults to 20m", () => {
    expect(parsePlanOptions({ plan: true })).toEqual({ interval: { text: "20m", ms: 1_200_000 }, source: {} });
    expect(parsePlanOptions({ plan: true, interval: "90s", upstream: "up/main", from: "abc" })).toEqual({
      interval: { text: "90s", ms: 90_000 },
      source: { upstream: "up/main", from: "abc" },
    });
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

  function writeConfig(more = ""): void {
    const sonar = "sonar:\n  organization: jane\n  projectKey: jane_fork\n";
    fork.clone.write("nightaudit.yml", `repo: jane/fork\n${sonar}${more}`);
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

  it("shows the plan without replaying anything", async () => {
    writeConfig();
    fork.pushToOrigin("a.txt", "fork\n");
    fork.upstream.write("src/a.ts", "1\n2\n");
    const code = fork.upstream.commit("code");
    const docs = fork.addUpstream("b");
    fork.upstream.write("a.txt", "two\n");
    const conflict = fork.upstream.commit("conflict");
    const { code: exitCode, out, err } = await run({ plan: true, upstream: "upstream/main", from: fork.base, interval: "45m" });
    expect({ exitCode, err }).toEqual({ exitCode: 0, err: "" });
    expect(out.split("\n")).toEqual([
      "Commit   Files  Lines  Subject   Pick",
      `${code.slice(0, 7)}      1      2  code      clean`,
      `${docs.slice(0, 7)}      0      0  add b     clean`,
      `${conflict.slice(0, 7)}      0      0  conflict  does not apply cleanly: a.txt`,
      "",
      "Already done:     0 replayed, 0 skipped",
      "Remaining:        3",
      "Code in scope:    1",
      "Will be skipped:  1",
      "Clean ones last:  1 h 30 min (2 at one per 45m)",
    ]);
    expect(existsSync(join(fork.clone.dir, REPLAY_LEDGER_FILE))).toBe(false);
    expect(fork.subjects()).toEqual(["base", "fork changes a.txt"]);
  });

  it("leaves out commits without code in scope with --skip-unscoped and says so", async () => {
    writeConfig();
    const docs = fork.addUpstream("README.md");
    fork.addUpstream("src/a.ts");
    const { code, out } = await run({ count: "1", "skip-unscoped": true, upstream: "upstream/main", from: fork.base });
    expect(code).toBe(0);
    expect(out).toContain(`left out ${docs.slice(0, 7)} (no code in scope): add README.md`);
    expect(out).toMatch(/done: 1 replayed, 0 skipped, 1 left out \(no code in scope\)$/);
    expect(fork.subjects()).toEqual(["base", "add src/a.ts"]);
  });

  it("has no code in scope in a commit of excluded files, with --plan and with --skip-unscoped", async () => {
    writeConfig('scope:\n  exclude: ["src/generated/**"]\n');
    const generated = fork.addUpstream("src/generated/api.ts");
    const source = { upstream: "upstream/main", from: fork.base };
    const { out } = await run({ plan: true, ...source });
    expect(out).toMatch(/^Remaining: +1$/m);
    expect(out).toMatch(/^Code in scope: +0$/m);
    const skipped = await run({ count: "1", "skip-unscoped": true, ...source });
    expect(skipped.out).toContain(`left out ${generated.slice(0, 7)} (no code in scope)`);
    expect(fork.subjects()).toEqual(["base"]);
  });

  it("warns with --plan when main does not have the start commit", async () => {
    writeConfig();
    const b = fork.addUpstream("b");
    fork.addUpstream("c");
    const { code, out, err } = await run({ plan: true, upstream: "upstream/main", from: b });
    expect(code).toBe(0);
    expect(err).toMatch(new RegExp(`^nightaudit replay: warning: main does not contain ${b.slice(0, 7)}\\. .*its parent\\?$`));
    expect(out).toMatch(/^Commit/);
  });

  it("shows only the totals when nothing is left", async () => {
    writeConfig();
    const { out } = await run({ plan: true, upstream: "upstream/main", from: fork.base });
    expect(out).toMatch(/^Already done:[^]*Remaining: +0\n[^]*last: +0 s \(0 at one per 20m\)$/);
  });

  it.each([{ once: true }, { count: "3" }, { interval: "20" }] as CliOptions[])("rejects --plan with %j", async (options) => {
    expect(await run({ plan: true, ...options })).toMatchObject({ code: 2, out: "" });
  });

  it("rejects --plan with --skip-unscoped", async () => {
    const result = await run({ plan: true, "skip-unscoped": true });
    expect(result).toMatchObject({ code: 2, out: "", err: expect.stringContaining("the plan already marks") as string });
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
