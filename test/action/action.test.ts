import { spawnSync } from "node:child_process";
import { accessSync, constants, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parse } from "yaml";

interface Step {
  uses?: string;
  run?: string;
  shell?: string;
  if?: string;
  with?: Record<string, unknown>;
}

interface Action {
  inputs?: unknown;
  runs: { using: string; steps: Step[] };
}

interface Workflow {
  on: Record<string, unknown>;
  permissions: Record<string, string>;
  jobs: Record<string, { "timeout-minutes": number; steps: Step[] }>;
}

const action = parse(readFileSync("action.yml", "utf8")) as Action;
const workflowText = readFileSync(".github/workflows/action-demo.yml", "utf8");
const workflow = parse(workflowText) as Workflow;
const SUMMARY = resolve("scripts/action/summary.sh");

describe("action.yml", () => {
  it("is a composite action without inputs", () => {
    expect(action.runs.using).toBe("composite");
    expect(action.inputs).toBeUndefined();
  });

  it("gives every run step a shell and no expression", () => {
    const runs = action.runs.steps.filter((step) => step.run !== undefined);
    expect(runs).toHaveLength(3);
    for (const step of runs) {
      expect(step.shell).toBe("bash");
      expect(step.run).not.toContain("${{");
      expect(step.run).toMatch(/^"\$GITHUB_ACTION_PATH\/scripts\/action\/[a-z]+\.sh"$/);
    }
  });

  it("pins every foreign action to a commit", () => {
    const uses = action.runs.steps.flatMap((step) => (step.uses === undefined ? [] : [step.uses]));
    expect(uses).toHaveLength(2);
    for (const ref of uses) expect(ref).toMatch(/^[\w.-]+\/[\w.-]+@[0-9a-f]{40}$/);
  });

  it("has executable scripts with strict mode", () => {
    for (const name of ["install", "demo", "summary"]) {
      const file = `scripts/action/${name}.sh`;
      accessSync(file, constants.X_OK);
      expect(readFileSync(file, "utf8")).toContain("set -euo pipefail");
    }
  });
});

describe("action-demo workflow", () => {
  it("starts only by hand, reads only and uses no secret", () => {
    expect(Object.keys(workflow.on)).toEqual(["workflow_dispatch"]);
    expect(workflow.permissions).toEqual({ contents: "read" });
    expect(workflowText).not.toContain("secrets");
    const job = Object.values(workflow.jobs)[0];
    expect(job?.["timeout-minutes"]).toBe(20);
    expect(job?.steps.at(-1)?.uses).toBe("./");
  });
});

describe("summary.sh", () => {
  let temp: string;
  let summary: string;

  beforeEach(() => {
    temp = mkdtempSync(join(tmpdir(), "action-"));
    summary = join(temp, "summary.md");
  });
  afterEach(() => {
    rmSync(temp, { recursive: true, force: true });
  });

  function runSummary(): number | null {
    const result = spawnSync(SUMMARY, [], {
      env: { PATH: process.env.PATH, RUNNER_TEMP: temp, GITHUB_STEP_SUMMARY: summary },
      timeout: 10_000,
    });
    return result.status;
  }

  it("appends the newest dated report and skips run logs", () => {
    const reports = join(temp, "nightaudit-demo", "clone", "reports");
    mkdirSync(reports, { recursive: true });
    writeFileSync(join(reports, "2026-12-16.md"), "old report\n");
    writeFileSync(join(reports, "2026-12-17.md"), "new report\n");
    writeFileSync(join(reports, "runlog-2026-12-18.md"), "run log\n");
    writeFileSync(summary, "before\n");

    expect(runSummary()).toBe(0);
    expect(readFileSync(summary, "utf8")).toBe("before\nnew report\n");
  });

  it("does nothing without a report", () => {
    expect(runSummary()).toBe(0);
    expect(() => readFileSync(summary, "utf8")).toThrow();
  });
});
