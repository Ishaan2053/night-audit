import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runTirion, type TirionOptions, type TirionRequest, type TirionRun } from "../../src/tirion/run.ts";
import { FakeTirion, type FakeReply } from "./fake-tirion.ts";

const DONE: FakeReply = {
  exit: 0,
  result: {
    session_id: "sess_1",
    outcome: { status: "completed" },
    exit_classification: "success",
    final_text: "All killed",
  },
};
const LOST: FakeReply = {
  exit: 75,
  result: { session_id: "sess_1", outcome: { status: "failed" }, exit_classification: "connection_lost", error: "offline" },
};
const TIMEOUT: FakeReply = {
  exit: 143,
  result: { session_id: "sess_1", outcome: { status: "cancelled" }, exit_classification: "cancelled" },
};

let tirion: FakeTirion;
let sleeps: number[];

beforeEach(() => {
  tirion = new FakeTirion();
  sleeps = [];
});

afterEach(() => {
  tirion.remove();
});

function run(request: Partial<TirionRequest> = {}, options: TirionOptions = {}): Promise<TirionRun> {
  const clock = {
    now: () => new Date(0),
    sleep: (ms: number) => {
      sleeps.push(ms);
      return Promise.resolve();
    },
    every: () => () => undefined,
  };
  return runTirion(
    { cwd: tirion.repo, promptFile: tirion.promptFile, timeoutSec: 60, ...request },
    { executable: tirion.executable, clock, env: {}, ...options },
  );
}

/** The session each run resumed. */
function resumed(): (string | undefined)[] {
  return tirion.runs.map(({ args }) => (args.includes("--resume") ? args[args.indexOf("--resume") + 1] : undefined));
}

describe("runTirion", () => {
  it("runs the prompt file unattended in the checkout", async () => {
    tirion.reply([DONE]);
    expect(await run()).toEqual({
      status: "done",
      sessionId: "sess_1",
      finalText: "All killed",
      attempts: 1,
      vortexReady: false,
    });
    expect(tirion.runs).toHaveLength(1);
    expect(tirion.runs[0]).toMatchObject({
      cwd: tirion.repo,
      stdin: "",
      args: [
        "--prompt", `@${tirion.promptFile}`,
        "--mode", "build",
        "--format", "result-json",
        "--prompt-permission-mode", "fail-on-ask",
        "--timeout", "60",
      ],
    });
  });

  it("passes the request limit and the session to resume", async () => {
    tirion.reply([DONE]);
    await run({ maxModelRequests: 12, resumeSessionId: "sess_0" });
    expect(tirion.runs[0]?.args.slice(-7)).toEqual([
      "--max-model-requests", "12",
      "--resume", "sess_0", "--folder-gone", "here", "--force-cross-workspace",
    ]);
  });

  it("names the model only when one is set, also when a session is resumed", async () => {
    tirion.reply([TIMEOUT, DONE, DONE]);
    await run({ model: "acme/night-1" });
    await run();
    const models = tirion.runs.map(({ args }) => (args.includes("--build-base-model") ? args[args.indexOf("--build-base-model") + 1] : undefined));
    expect(models).toEqual(["acme/night-1", "acme/night-1", undefined]);
    expect(resumed()).toEqual([undefined, "sess_1", undefined]);
  });

  it("opens a resumed session here, also from another worktree, and only when resuming", async () => {
    tirion.reply([TIMEOUT, DONE]);
    await run();
    const flags = tirion.runs.map(({ args }) => ["--resume", "--folder-gone", "--force-cross-workspace"].map((flag) => args.includes(flag)));
    expect(flags).toEqual([[false, false, false], [true, true, true]]);
    expect(tirion.runs[1]?.args.slice(-5)).toEqual(["--resume", "sess_1", "--folder-gone", "here", "--force-cross-workspace"]);
  });

  it("passes Vortex settings on, but not the secrets of Night Audit", async () => {
    tirion.reply([DONE]);
    const vortex = { TIRION_VORTEX_TOKEN: "v-token", TIRION_VORTEX_PROJECT: "shop", TIRION_VORTEX_ORGANIZATION: "acme" };
    await run({}, { env: { ...vortex, TIRION_VORTEX_CLOUD: "", GITHUB_TOKEN: "gh", SONAR_TOKEN: "sonar" } });
    expect(tirion.calls).toHaveLength(2);
    for (const { env } of tirion.calls) {
      expect(env).toMatchObject(vortex);
      for (const name of ["TIRION_VORTEX_CLOUD", "GITHUB_TOKEN", "SONAR_TOKEN"]) expect(env).not.toHaveProperty(name);
    }
  });

  it("checks Vortex once, also when the run is repeated", async () => {
    tirion.reply([LOST, DONE], { exit: 0 });
    expect(await run()).toMatchObject({ status: "done", vortexReady: true });
    expect(tirion.calls.map(({ args }) => args[0])).toEqual(["vortex", "--prompt", "--prompt"]);
    expect(tirion.calls[0]?.args).toEqual(["vortex", "status"]);
  });

  it("resumes after a lost connection, waiting longer each time", async () => {
    tirion.reply([LOST, LOST, LOST, DONE]);
    expect(await run()).toMatchObject({ status: "done", attempts: 4 });
    expect(resumed()).toEqual([undefined, "sess_1", "sess_1", "sess_1"]);
    expect(sleeps).toEqual([30_000, 60_000, 120_000]);
  });

  it("parks after three retries of a lost connection", async () => {
    tirion.reply([LOST, LOST, LOST, LOST, DONE]);
    expect(await run()).toMatchObject({ status: "parked", reason: "connection-lost", detail: "offline", attempts: 4 });
  });

  it("starts again when the connection was lost before there was a session", async () => {
    tirion.reply([{ exit: 75 }, DONE]);
    expect(await run()).toMatchObject({ status: "done", attempts: 2 });
    expect(resumed()).toEqual([undefined, undefined]);
  });

  it("keeps the given session when a failed run does not name one", async () => {
    tirion.reply([{ exit: 75 }, DONE]);
    await run({ resumeSessionId: "sess_0" });
    expect(resumed()).toEqual(["sess_0", "sess_0"]);
  });

  it("resumes once after a timeout", async () => {
    tirion.reply([TIMEOUT, DONE]);
    expect(await run()).toMatchObject({ status: "done", attempts: 2 });
    expect(resumed()).toEqual([undefined, "sess_1"]);
    expect(sleeps).toEqual([]);
  });

  it("parks after a second timeout, also with a lost connection in between", async () => {
    tirion.reply([TIMEOUT, LOST, TIMEOUT, DONE]);
    expect(await run()).toMatchObject({ status: "parked", reason: "timeout", detail: "cancelled", attempts: 3 });
  });

  it("stops a run that ignores its own limit and resumes the session it printed", async () => {
    tirion.reply([{ exit: 0, hang: true, stderr: "tirion: session sess_abc\n" }, DONE]);
    expect(await run({ timeoutSec: 1 }, { graceMs: 1000 })).toMatchObject({ status: "done", attempts: 2 });
    expect(resumed()).toEqual([undefined, "sess_abc"]);
  });

  it.each([
    ["permission_fail", { status: "failed" }, "permission_fail"],
    ["budget_cap", { status: "failed" }, "budget_cap"],
    // What Tirion reports when --max-model-requests is reached.
    ["incomplete", { status: "incomplete", reason: "step_limit" }, "budget_cap"],
    ["incomplete", { status: "incomplete", reason: "max_tokens" }, "failed"],
    // Only a check that Tirion chose itself still failed.
    ["incomplete", { status: "incomplete", reason: "recovery_exhausted" }, "unverified"],
    ["permission_fail", { status: "incomplete", reason: "recovery_exhausted" }, "permission_fail"],
    ["budget_cap", { status: "incomplete", reason: "recovery_exhausted" }, "budget_cap"],
    ["failure", { status: "failed", reason: "recovery_exhausted" }, "failed"],
    ["failure", "failed", "failed"],
  ])("parks exit 1 with %s and outcome %j as %s", async (classification, outcome, reason) => {
    tirion.reply([{ exit: 1, result: { session_id: "sess_1", outcome, exit_classification: classification } }, DONE]);
    expect(await run()).toMatchObject({ status: "parked", reason, attempts: 1, sessionId: "sess_1" });
  });

  it("says why a run was incomplete", async () => {
    tirion.reply([{ exit: 1, result: { outcome: { status: "incomplete", reason: "step_limit" } } }]);
    expect(await run()).toMatchObject({ detail: "incomplete: step_limit", sessionId: undefined });
  });

  it.each([
    [1, "failed"],
    [2, "usage-error"],
    [3, "not-found"],
    [130, "interrupted"],
    [99, "unknown"],
  ])("parks exit %i without a result as %s", async (exit, reason) => {
    tirion.reply([{ exit, stderr: "error: broken\n" }, DONE]);
    expect(await run()).toMatchObject({ status: "parked", reason, detail: "error: broken", attempts: 1 });
  });

  it("does not trust a success without a readable result", async () => {
    tirion.reply([{ exit: 0, result: "hello" }]);
    expect(await run()).toMatchObject({ status: "parked", reason: "invalid-output", detail: "Tirion wrote no result" });
  });

  it("parks when Tirion cannot be started", async () => {
    const result = await run({}, { executable: `${tirion.executable}-missing` });
    expect(result).toMatchObject({ status: "parked", reason: "failed", vortexReady: false });
  });

  it("masks secrets in what it returns", async () => {
    const result = { outcome: "failed", error: "bad token v-secret", final_text: "used v-secret" };
    tirion.reply([{ exit: 1, result }]);
    expect(await run({}, { env: { TIRION_VORTEX_TOKEN: "v-secret" } })).toMatchObject({
      detail: "bad token ***",
      finalText: "used ***",
    });
  });
});
