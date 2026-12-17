import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { closeDefaultTraceEgress, closeFutureAgiTracing, InMemoryTraceSink } from "@future-agi/omega-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runBatch } from "../src/pipeline/workflow.ts";
import { tick } from "../src/schedule/nights.ts";
import { traceSink } from "../src/trace.ts";
import { CONFIG, SOURCE_FILE, World } from "./pipeline/world.ts";
import { TempFork } from "./replay/fork.ts";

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

describe("runBatch", () => {
  it("records its steps in the given sink", async () => {
    const sink = new InMemoryTraceSink();
    const steps = { commit: () => Promise.resolve("done"), reporter: () => Promise.resolve("done") };
    await runBatch(join(dir, "workflow.json"), { id: "batch-1", shas: ["abc"] }, steps, sink);
    expect(sink.events.map(({ kind }) => kind)).toContain("workflow.step.finished");
  });
});
