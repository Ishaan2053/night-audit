import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runChecks } from "../../src/doctor/checks.ts";
import { checkTirion, parseDoctorReport, tirionCheck, type TirionCheckOptions } from "../../src/doctor/tirion.ts";
import { FakeTirion, type FakeReply } from "../tirion/fake-tirion.ts";

function report(checks: unknown[], ok = true): unknown {
  return { schema: 1, command: "doctor.report", data: { ok, failures: ok ? 0 : 1, warnings: 0, checks } };
}

const HEALTHY: FakeReply = {
  exit: 0,
  result: report([{ name: "provider:claude-plan", status: "ok", detail: "signed in", version: "2.1.0" }]),
};
const SIGNED_OUT: FakeReply = {
  exit: 1,
  result: report([{ name: "provider:claude-plan", status: "fail", detail: "not signed in" }], false),
};
const BASE_ARGS = ["doctor", "--json", "--only", "provider", "--no-repo-profile", "--no-update-check"];

let tirion: FakeTirion;
beforeEach(() => {
  tirion = new FakeTirion();
});
afterEach(() => {
  tirion.remove();
});

function options(overrides: Partial<TirionCheckOptions> = {}): TirionCheckOptions {
  return { executable: tirion.executable, cwd: tirion.repo, env: {}, probe: false, ...overrides };
}

describe("parseDoctorReport", () => {
  it("reads the checks of a doctor report and nothing else", () => {
    expect(parseDoctorReport(JSON.stringify(HEALTHY.result))).toEqual([
      { name: "provider:claude-plan", status: "ok", detail: "signed in" },
    ]);
    expect(parseDoctorReport("hello")).toBeUndefined();
    expect(parseDoctorReport(JSON.stringify({ command: "other", data: { checks: [] } }))).toBeUndefined();
    expect(parseDoctorReport(JSON.stringify({ command: "doctor.report", data: {} }))).toBeUndefined();
  });
});

describe("Tirion check", () => {
  it("is ok when the provider is, says it did not probe, and passes no GitHub, SonarQube or Slack secret", async () => {
    tirion.replyDoctor(HEALTHY);
    const env = { GITHUB_TOKEN: "ghp_secret", SONAR_TOKEN: "sqp_secret", NIGHTAUDIT_SLACK_WEBHOOK: "x", TIRION_HOME: "/t" };
    const result = await checkTirion(options({ env }));
    expect(result).toEqual({ status: "ok", detail: "provider:claude-plan ok: signed in; not probed" });
    const [call] = tirion.calls;
    expect(call?.args).toEqual(BASE_ARGS);
    expect(call?.env).not.toHaveProperty("GITHUB_TOKEN");
    expect(call?.env).not.toHaveProperty("SONAR_TOKEN");
    expect(call?.env).not.toHaveProperty("NIGHTAUDIT_SLACK_WEBHOOK");
    expect(call?.env).toHaveProperty("TIRION_HOME", "/t");
  });

  it("passes --probe only when asked for", async () => {
    tirion.replyDoctor(HEALTHY);
    const result = await checkTirion(options({ probe: true }));
    expect(result.detail).toContain("(probed)");
    expect(tirion.calls.map(({ args }) => args)).toEqual([[...BASE_ARGS, "--probe"]]);
    expect(tirion.runs).toEqual([]);
  });

  it("fails with the detail of a failed check", async () => {
    tirion.replyDoctor(SIGNED_OUT);
    expect(await checkTirion(options())).toMatchObject({
      status: "fail",
      detail: "provider:claude-plan fail: not signed in; not probed",
      fix: expect.stringContaining("sign in") as unknown,
    });
  });

  it("fails on an exit code other than 0, even with a report that looks fine", async () => {
    tirion.replyDoctor({ ...HEALTHY, exit: 2, stderr: "boom\n" });
    expect(await checkTirion(options())).toMatchObject({ status: "fail", detail: expect.stringContaining("exited with 2: boom") as unknown });
  });

  it("warns when the reply is not the expected JSON", async () => {
    tirion.replyDoctor({ exit: 0, result: "all good\n" });
    expect(await checkTirion(options())).toMatchObject({ status: "warn", detail: expect.stringContaining("no") as unknown });
  });

  it("warns on a provider warning and when there is no provider check", async () => {
    tirion.replyDoctor({ exit: 0, result: report([{ name: "provider:x", status: "warn", detail: "old" }]) });
    expect((await checkTirion(options())).status).toBe("warn");
    tirion.replyDoctor({ exit: 0, result: report([]) });
    expect((await checkTirion(options())).status).toBe("warn");
  });

  it("stops a hanging Tirion at its limit and fails", async () => {
    tirion.replyDoctor({ exit: 0, hang: true });
    const [finding] = await runChecks([tirionCheck(options({ timeoutMs: 1000 }))]);
    expect(finding).toMatchObject({ name: "Tirion provider", status: "fail", detail: expect.stringContaining("143") as unknown });
  });

  it("gives the check more time than Tirion, and more with --probe", () => {
    expect(tirionCheck(options()).timeoutMs).toBe(30_000);
    expect(tirionCheck(options({ probe: true })).timeoutMs).toBe(120_000);
  });

  it("never shows a secret in the detail", async () => {
    const marker = "MARKER-anthropic-key-0123456789";
    const detail = `key ${marker} and sk-ant-abcdefghijklmnop rejected`;
    tirion.replyDoctor({ exit: 1, result: report([{ name: "provider:anthropic", status: "fail", detail }], false) });
    const result = await checkTirion(options({ env: { ANTHROPIC_API_KEY: marker } }));
    expect(result.status).toBe("fail");
    expect(result.detail).not.toContain(marker);
    expect(result.detail).not.toContain("sk-ant-abcdefghijklmnop");
  });
});
