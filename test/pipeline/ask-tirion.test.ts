import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parseConfig } from "../../src/config/schema.ts";
import { askTirion } from "../../src/pipeline/ask-tirion.ts";
import { Meter } from "../../src/pipeline/meter.ts";
import type { PipelineDeps } from "../../src/pipeline/types.ts";
import type { TirionRequest, TirionRun } from "../../src/tirion/run.ts";
import { FakeClock } from "../replay/fork.ts";

const DONE: TirionRun = { status: "done", sessionId: "sess_2", finalText: "", attempts: 1, vortexReady: false };
const UNKNOWN: TirionRun = { ...DONE, sessionId: undefined, status: "parked", reason: "not-found", detail: "unknown session" };

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "ask-tirion-"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

/** Runs one job against Tirion that answers with `replies` in turn. */
async function ask(replies: TirionRun[], resumeSessionId?: string, tirion?: { model: string }) {
  const requests: TirionRequest[] = [];
  const lines: string[] = [];
  const clock = new FakeClock();
  const deps = {
    config: parseConfig({ repo: "acme/shop", sonar: { organization: "acme", projectKey: "acme_shop" }, tirion }),
    git: { dir },
    clock,
    log: (line: string) => lines.push(line),
    tirion: (request: TirionRequest) => {
      requests.push(request);
      return Promise.resolve(replies.shift() ?? DONE);
    },
  } as unknown as PipelineDeps;
  const meter = new Meter({ minutes: 60, mutants: 10, tirionRuns: 10 }, { minutes: 0, mutants: 0, tirionRuns: 0 }, clock);
  const sessions = ["sess_1"];
  const run = await askTirion(deps, meter, { name: "job", cwd: dir, prompt: "Fix it.", sessions, resumeSessionId });
  return { run, requests, lines, sessions, runs: meter.used.tirionRuns };
}

describe("askTirion", () => {
  it("starts fresh without a session", async () => {
    const { requests } = await ask([DONE]);
    expect(requests.map(({ resumeSessionId }) => resumeSessionId)).toEqual([undefined]);
  });

  it("asks for the configured model at every start, and for none by default", async () => {
    const { requests } = await ask([UNKNOWN, DONE], "sess_0", { model: "acme/night-1" });
    expect(requests.map(({ model }) => model)).toEqual(["acme/night-1", "acme/night-1"]);
    expect((await ask([DONE])).requests.map(({ model }) => model)).toEqual([undefined]);
  });

  it("continues the given session", async () => {
    const { run, requests, sessions, runs } = await ask([{ ...DONE, sessionId: "sess_1" }], "sess_1");
    expect(run.status).toBe("done");
    expect(requests.map(({ resumeSessionId }) => resumeSessionId)).toEqual(["sess_1"]);
    expect(sessions).toEqual(["sess_1"]);
    expect(runs).toBe(1);
  });

  it("stores the session that Tirion answers with last, also a new one", async () => {
    const { sessions } = await ask([{ ...DONE, sessionId: "sess_3" }], "sess_1");
    expect(sessions).toEqual(["sess_1", "sess_3"]);
  });

  it("starts once more without a session when Tirion does not know it", async () => {
    const { run, requests, sessions, runs, lines } = await ask([UNKNOWN, UNKNOWN], "sess_0");
    expect(requests.map(({ resumeSessionId }) => resumeSessionId)).toEqual(["sess_0", undefined]);
    expect(run).toMatchObject({ status: "parked", reason: "not-found" });
    expect(runs).toBe(2);
    expect(sessions).toEqual(["sess_1"]);
    expect(lines).toEqual(["Tirion does not know the session sess_0; starting a new one"]);
  });

  it("keeps the session of the fresh start", async () => {
    const { run, sessions, runs } = await ask([UNKNOWN, DONE], "sess_0");
    expect(run.status).toBe("done");
    expect(sessions).toEqual(["sess_1", "sess_2"]);
    expect(runs).toBe(2);
  });
});
