import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { PullRequestChecks } from "../../src/git/github.ts";
import { collectFailure } from "../../src/pipeline/gate-failure.ts";
import { TempFork } from "../replay/fork.ts";
import { CONFIG, SOURCE_FILE, World } from "./world.ts";

const JOB_URL = "https://github.com/acme/shop/actions/runs/7/job/42";
const CONDITION = { metric: "new_coverage", passed: false, actual: "10", threshold: "80" };

let fork: TempFork;
let world: World;
beforeEach(() => {
  fork = new TempFork();
  fork.clone.write("nightaudit.yml", CONFIG);
  world = new World(fork.clone.dir, fork.origin);
});
afterEach(() => {
  fork.remove();
});

function readChecks(number: number): Promise<PullRequestChecks> {
  return world.failureDeps().pulls.readChecks(number);
}

describe("collectFailure in World", () => {
  it("describes a red pull request", async () => {
    fork.pushToOrigin(SOURCE_FILE, "weak\n");
    world.checks = [{ name: "test", status: "COMPLETED", conclusion: "FAILURE", detailsUrl: JOB_URL }];
    world.gate = "failed";
    world.conditions = [CONDITION];
    world.gh.jobLogs.set("42", "2026-12-18T20:00:00.0000000Z FAIL test/price.test.ts\n2026-12-18T20:00:01.0000000Z ##[error]exit 1\n");
    expect(await world.run()).toEqual({ code: 0, err: [] });
    expect(world.gh.pulls).toMatchObject([{ number: 1, state: "OPEN" }]);

    const checks = await readChecks(1);
    expect(await collectFailure(world.failureDeps(), 1, checks.headSha, checks.checks)).toEqual({
      checks: [{ name: "test", url: JOB_URL, log: "FAIL test/price.test.ts\n##[error]exit 1" }],
      conditions: [CONDITION],
      issues: [],
    });
  });

  it("follows a new push to the branch, with the checks and the gate of the new head", async () => {
    fork.pushToOrigin(SOURCE_FILE, "weak\n");
    const red = new Set<string>();
    world.checksOn = (head) => [{ name: "test", status: "COMPLETED", conclusion: red.has(head) ? "FAILURE" : "SUCCESS" }];
    world.gateOn = (head) => (red.has(head) ? "failed" : "passed");
    world.conditionsOn = (head) => (red.has(head) ? [CONDITION] : []);
    world.onEvent = (event) => {
      // The first head turns red before the Gatekeeper looks.
      if (event === "gh create") red.add(world.gh.pulls[0]?.headRefOid ?? "");
    };
    expect(await world.run()).toEqual({ code: 0, err: [] });
    const [pull] = world.gh.pulls;
    const first = pull?.headRefOid ?? "";
    expect(await collectFailure(world.failureDeps(), 1, first, (await readChecks(1)).checks)).toMatchObject({ conditions: [CONDITION] });

    // A repair pushes a new commit onto the branch of the pull request.
    fork.clone.run("fetch", "--quiet", "origin", pull?.headRefName ?? "");
    const repaired = fork.clone.run("commit-tree", "FETCH_HEAD^{tree}", "-p", "FETCH_HEAD", "-m", "repair");
    fork.clone.run("push", "--quiet", "origin", `${repaired}:refs/heads/${pull?.headRefName ?? ""}`);
    const checks = await readChecks(1);
    expect(checks.headSha).toBe(repaired);
    expect(checks.state).toBe("passed");
    expect(await collectFailure(world.failureDeps(), 1, repaired, checks.checks)).toBeUndefined();
  });
});
