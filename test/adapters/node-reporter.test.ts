import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { NODE_REPORTER, nodeTestArgs, parseNodeReport } from "../../src/adapters/node-test-runner.ts";
import { helperPath } from "../../src/adapters/python-env.ts";

interface TestEvent {
  type: string;
  data: Record<string, unknown>;
}

type Reporter = (source: AsyncIterable<TestEvent>) => AsyncGenerator<string>;

/** The reporter has no types: it is plain JavaScript that Node loads. */
async function loadReporter(): Promise<Reporter> {
  const url = pathToFileURL(helperPath(NODE_REPORTER)).href;
  const module = (await import(url)) as { default: Reporter };
  return module.default;
}

const FILE = join(process.cwd(), "test/a.test.mjs");

function event(type: string, name: string, nesting: number, extra: Record<string, unknown> = {}): TestEvent {
  return { type, data: { name, nesting, file: FILE, ...extra } };
}

const test = { details: { type: "test" } };
const suite = { details: { type: "suite" } };

async function report(events: TestEvent[]): Promise<unknown[]> {
  const reporter = await loadReporter();
  async function* source() {
    await Promise.resolve();
    yield* events;
  }
  const lines: unknown[] = [];
  for await (const line of reporter(source())) lines.push(JSON.parse(line));
  return lines;
}

describe("nightaudit_node_reporter", () => {
  it("names a test by its suites, reported after their children", async () => {
    const lines = await report([
      event("test:start", "outer", 0),
      event("test:start", "inner", 1),
      event("test:start", "works", 2),
      event("test:pass", "works", 2, test),
      event("test:pass", "inner", 1, suite),
      event("test:start", "next", 1),
      event("test:pass", "next", 1, test),
      event("test:pass", "outer", 0, suite),
      event("test:start", "top", 0),
      event("test:pass", "top", 0, test),
      event("test:diagnostic", "tests 3", 0),
    ]);
    expect(lines).toEqual([
      { file: FILE, name: "outer inner works", status: "passed" },
      { file: FILE, name: "outer next", status: "passed" },
      { file: FILE, name: "top", status: "passed" },
    ]);
  });

  it("reads skipped, todo and failed tests", async () => {
    const error = { details: { type: "test", error: { message: "1 == 2" } } };
    const lines = await report([
      event("test:start", "outer", 0),
      event("test:start", "skipped", 1),
      event("test:pass", "skipped", 1, { ...test, skip: true }),
      event("test:start", "todo", 1),
      event("test:fail", "todo", 1, { ...error, todo: "later" }),
      event("test:start", "kept", 1),
      event("test:pass", "kept", 1, { ...test, skip: false }),
      event("test:start", "fails", 1),
      event("test:fail", "fails", 1, error),
      event("test:fail", "outer", 0, { details: { type: "suite", error: { message: "1 subtest failed" } } }),
    ]);
    expect(lines).toEqual([
      { file: FILE, name: "outer skipped", status: "skipped" },
      { file: FILE, name: "outer todo", status: "skipped" },
      { file: FILE, name: "outer kept", status: "passed" },
      { file: FILE, name: "outer fails", status: "failed", failure: "1 == 2" },
    ]);
  });

  it("gives a file that does not load an empty name", async () => {
    const lines = await report([
      event("test:start", "test/a.test.mjs", 0),
      event("test:fail", "test/a.test.mjs", 0, { details: { type: "test", error: { message: "test failed" } } }),
      event("test:start", FILE, 0),
      event("test:fail", FILE, 0, { details: {} }),
    ]);
    expect(lines).toEqual([
      { file: FILE, name: "", status: "failed", failure: "test failed" },
      { file: FILE, name: "", status: "failed", failure: "" },
    ]);
  });
});

describe("parseNodeReport", () => {
  it("reads one test per line, relative to the repository", () => {
    const text = [
      JSON.stringify({ file: "/repo/test/a.test.mjs", name: "adds", status: "passed" }),
      "",
      JSON.stringify({ file: "/repo/test/a.test.mjs", name: "", status: "failed", failure: "boom" }),
      JSON.stringify({ name: "no file", status: "skipped" }),
    ].join("\n");
    expect(parseNodeReport(text, "/repo")).toEqual([
      { file: "test/a.test.mjs", name: "adds", status: "passed" },
      { file: "test/a.test.mjs", name: "", status: "failed", failure: "boom" },
      { file: "", name: "no file", status: "skipped" },
    ]);
  });

  it("rejects a test without a status", () => {
    expect(() => parseNodeReport(JSON.stringify({ name: "a", status: "odd" }), "/repo")).toThrow("without a status");
  });
});

describe("nodeTestArgs", () => {
  it("passes paths as globs that match only themselves", () => {
    expect(nodeTestArgs(["test/[id].test.mjs", "-a.test.js"], "/work/r.jsonl")).toEqual([
      "--test",
      `--test-reporter=${helperPath(NODE_REPORTER)}`,
      "--test-reporter-destination=/work/r.jsonl",
      "test/[[]id[]].test.mjs",
      "./-a.test.js",
    ]);
  });
});
