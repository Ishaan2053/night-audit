import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { closeDefaultTraceEgress, closeFutureAgiTracing, InMemoryTraceSink, withCustomSpan, type TraceEvent } from "@future-agi/omega-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createAgents } from "../src/agents/run-agent.ts";
import { parseConfig } from "../src/config/schema.ts";
import { COMMIT_STAGES } from "../src/pipeline/types.ts";
import { runBatch } from "../src/pipeline/workflow.ts";
import { nightOf } from "../src/report/night.ts";
import { tick } from "../src/schedule/nights.ts";
import { openTrace, TRACE_DIR, traceSink } from "../src/trace.ts";
import { FakeClaude, success } from "./agents/fake-claude.ts";
import { CONFIG, SOURCE_FILE, World } from "./pipeline/world.ts";
import { FakeClock, TempFork } from "./replay/fork.ts";

const KEYS = { FI_API_KEY: "made-up-key", FI_SECRET_KEY: "made-up-secret" };

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "nightaudit-trace-"));
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  rmSync(dir, { recursive: true, force: true });
});

/** As in a terminal that has the keys. vitest.config.ts switches Omega's tracing off. */
function stubProcessEnv(more: Record<string, string> = {}): void {
  for (const [name, value] of Object.entries({ ...KEYS, OMEGA_FI_TRACING: "", ...more })) vi.stubEnv(name, value);
}

function stubFetch() {
  const request = vi.fn(() => Promise.reject(new Error("no network in unit tests")));
  vi.stubGlobal("fetch", request);
  return request;
}

describe("traceSink", () => {
  it("is the local sink without keys in the given environment", () => {
    const local = new InMemoryTraceSink();
    expect(traceSink({}, local)).toBe(local);
    expect(traceSink({ FI_API_KEY: KEYS.FI_API_KEY }, local)).toBe(local);
    stubProcessEnv();
    expect(traceSink({}, local)).toBe(local);
    expect(traceSink({})).toBeInstanceOf(InMemoryTraceSink);
  });

  it("adds Future AGI when the given environment has both keys", async () => {
    const local = new InMemoryTraceSink();
    try {
      expect(traceSink(KEYS, local)).not.toBe(local);
    } finally {
      await closeFutureAgiTracing();
    }
  });
});

describe("keys that are only in process.env", () => {
  it("do not make a run send traces", async () => {
    stubProcessEnv();
    const request = stubFetch();
    const fork = new TempFork();
    try {
      fork.clone.write("nightaudit.yml", CONFIG);
      fork.pushToOrigin(SOURCE_FILE, "fine\n");
      const world = new World(fork.clone.dir, fork.origin);
      expect(await world.run()).toEqual({ code: 0, err: [] });
      // Sends what is still waiting.
      await closeDefaultTraceEgress();
      expect(request).not.toHaveBeenCalled();
    } finally {
      fork.remove();
    }
  });

  it("do not make a scheduled tick send traces, nor does an OTLP endpoint", async () => {
    stubProcessEnv({ OTEL_EXPORTER_OTLP_ENDPOINT: "http://otel.test" });
    const request = stubFetch();
    mkdirSync(join(dir, ".nightaudit"));
    const due = new Date("2026-12-17T23:00:00.000Z");
    const nights = await tick({ repo: dir, now: due, due, work: () => Promise.resolve() });
    expect(nights).toMatchObject([{ status: "succeeded" }]);
    await closeDefaultTraceEgress();
    expect(request).not.toHaveBeenCalled();
  });
});

/** The events in the trace files under `repo`, and the names of the files. */
function traceFiles(repo: string): { names: string[]; events: TraceEvent[] } {
  const traces = join(repo, TRACE_DIR);
  const names = readdirSync(traces).filter((name) => name.endsWith(".json"));
  const events = names.flatMap((name) => JSON.parse(readFileSync(join(traces, name), "utf8")) as TraceEvent[]);
  return { names, events };
}

function stepsFinished(events: TraceEvent[]): number {
  return events.filter(({ kind }) => kind === "workflow.step.finished").length;
}

describe("a run", () => {
  it("writes one trace file for the night with every stage, and keeps it in a second run", async () => {
    const fork = new TempFork();
    try {
      fork.clone.write("nightaudit.yml", CONFIG);
      fork.pushToOrigin(SOURCE_FILE, "fine\n");
      const world = new World(fork.clone.dir, fork.origin);
      expect(await world.run()).toEqual({ code: 0, err: [] });
      const first = traceFiles(fork.clone.dir);
      expect(first.names).toHaveLength(1);
      const text = JSON.stringify(first.events);
      for (const stage of COMMIT_STAGES) expect(text).toMatch(new RegExp(`-${stage}"`));
      expect(stepsFinished(first.events)).toBeGreaterThanOrEqual(COMMIT_STAGES.length);

      fork.pushToOrigin(SOURCE_FILE, "fine again\n");
      expect(await world.run()).toEqual({ code: 0, err: [] });
      const second = traceFiles(fork.clone.dir);
      expect(second.names).toEqual(first.names);
      expect(second.events.slice(0, first.events.length)).toEqual(first.events);
      expect(stepsFinished(second.events)).toBeGreaterThan(stepsFinished(first.events));
    } finally {
      fork.remove();
    }
  });

  it("ends well with a damaged trace file, and logs it once", async () => {
    const fork = new TempFork();
    try {
      fork.clone.write("nightaudit.yml", CONFIG);
      fork.pushToOrigin(SOURCE_FILE, "fine\n");
      const world = new World(fork.clone.dir, fork.origin);
      const night = nightOf(world.clock.now());
      mkdirSync(join(fork.clone.dir, TRACE_DIR), { recursive: true });
      writeFileSync(join(fork.clone.dir, TRACE_DIR, `${night}.json`), "{");
      expect(await world.run()).toEqual({ code: 0, err: [] });
      expect(world.lines.filter((line) => line.includes("trace"))).toHaveLength(1);
    } finally {
      fork.remove();
    }
  });
});

describe("openTrace", () => {
  it("lets the agents write to the same file", async () => {
    const claude = new FakeClaude();
    try {
      claude.reply(success({ result: "fine" }));
      const lines: string[] = [];
      const { sink, close } = openTrace(dir, "2026-12-17", {}, (line) => lines.push(line), () => Promise.resolve());
      await runBatch(join(dir, "workflow.json"), { id: "batch-1", shas: ["abc"] }, { commit: () => Promise.resolve("done"), reporter: () => Promise.resolve("done") }, sink);
      const { agents: config } = parseConfig({ repo: "acme/shop", sonar: { organization: "acme", projectKey: "acme_shop" }, agents: { model: "claude-plan", timeoutSec: 20 } });
      const agents = createAgents({ config, executable: claude.executable, clock: new FakeClock(), env: {}, trace: sink });
      expect(await agents?.askText({ name: "brief", commit: "0123456789abcdef", prompt: "Say something." })).toMatchObject({ source: "model" });
      await close();
      const { names, events } = traceFiles(dir);
      expect(names).toEqual(["2026-12-17.json"]);
      const kinds = events.map(({ kind }) => kind);
      expect(kinds).toContain("workflow.step.finished");
      expect(kinds).toContain("model.responded");
      expect(JSON.stringify(events.filter(({ kind }) => kind === "run.started"))).toContain("brief-0123456");
      expect(new Set(events.map(({ traceId }) => traceId)).size).toBeGreaterThan(1);
      expect(lines).toEqual([]);
    } finally {
      claude.remove();
    }
  });

  it("returns from close in time although the flush hangs", async () => {
    const lines: string[] = [];
    const flush = (): Promise<void> => new Promise(() => undefined);
    const { close } = openTrace(dir, "2026-12-17", {}, (line) => lines.push(line), flush, 50);
    await expect(close()).resolves.toBeUndefined();
    expect(lines).toEqual(["the trace was not finished within 0.05 seconds"]);
  });

  it("logs a failing flush and does not reject", async () => {
    const lines: string[] = [];
    const { close } = openTrace(dir, "2026-12-17", {}, (line) => lines.push(line), () => Promise.reject(new Error("offline")));
    await expect(close()).resolves.toBeUndefined();
    expect(lines).toEqual(["could not finish the trace: offline"]);
  });

  it("logs only the first failed write", async () => {
    mkdirSync(join(dir, TRACE_DIR), { recursive: true });
    writeFileSync(join(dir, TRACE_DIR, "2026-12-17.json"), "{");
    const lines: string[] = [];
    const { sink, close } = openTrace(dir, "2026-12-17", {}, (line) => lines.push(line), () => Promise.resolve());
    const steps = { commit: () => Promise.resolve("done"), reporter: () => Promise.resolve("done") };
    await runBatch(join(dir, "workflow.json"), { id: "batch-1", shas: ["abc"] }, steps, sink);
    await close();
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^could not write the trace/);
  });
});

describe("runBatch", () => {
  it("records its steps in the given sink", async () => {
    const sink = new InMemoryTraceSink();
    const steps = { commit: () => Promise.resolve("done"), reporter: () => Promise.resolve("done") };
    await runBatch(join(dir, "workflow.json"), { id: "batch-1", shas: ["abc"] }, steps, sink);
    expect(sink.events.map(({ kind }) => kind)).toContain("workflow.step.finished");
  });

  // T88 spike, docs/SPIKES.md: Omega 1.4.0 gives a workflow tool step no recorder, so a custom span in
  // a step is not recorded. When an upgrade changes that, this test fails and T88 can be built.
  it("does not record a custom span inside a tool step", async () => {
    const sink = new InMemoryTraceSink();
    const steps = {
      commit: () => withCustomSpan("spike", { probe: true }, () => "done"),
      reporter: () => Promise.resolve("done"),
    };
    await runBatch(join(dir, "workflow.json"), { id: "batch-1", shas: ["abc"] }, steps, sink);
    const kinds = sink.events.map(({ kind }) => kind);
    expect(kinds).toContain("workflow.step.finished");
    expect(kinds).not.toContain("span.custom");
  });
});
