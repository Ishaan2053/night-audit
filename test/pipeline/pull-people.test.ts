import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CommandError } from "../../src/git/command.ts";
import { SonarError } from "../../src/sonar/errors.ts";
import { TempFork } from "../replay/fork.ts";
import { CONFIG, DONE, SOURCE_FILE, TEST_FILE, World, write } from "./world.ts";

const LABEL = "labels[]=night-audit";
const PEOPLE = `${CONFIG}pullRequests:\n  labels: [night-audit]\n  reviewers: [mona, acme/core]\n`;

let fork: TempFork;
let world: World;
beforeEach(() => {
  fork = new TempFork();
  world = new World(fork.clone.dir, fork.origin);
});
afterEach(() => {
  fork.remove();
});

/** Audits one commit that sets the source file. Returns its SHA. */
async function audit(source: string, config = PEOPLE): Promise<string> {
  fork.clone.write("nightaudit.yml", config);
  fork.pushToOrigin(SOURCE_FILE, source);
  const sha = fork.clone.run("rev-parse", "HEAD");
  expect(await world.run()).toEqual({ code: 0, err: [] });
  return sha;
}

function asked(number: number): string[] {
  const path = `pulls/${String(number)}/requested_reviewers`;
  return [`${path} reviewers[]=mona`, `${path} team_reviewers[]=core`];
}

function failures(): string[] {
  return world.lines.filter((line) => line.includes("could not apply pullRequests."));
}

describe("pullRequests", { timeout: 60_000 }, () => {
  it("labels every pull request, and asks reviewers only for the one that waits", async () => {
    await audit("weak\nfine smell\n");
    expect(world.gh.pulls).toMatchObject([
      { state: "MERGED", labels: ["night-audit"], reviewers: [] },
      { state: "OPEN", labels: ["night-audit"], reviewers: ["mona", "team:core"] },
    ]);
    expect(world.gh.posts).toEqual([`issues/1/labels ${LABEL}`, `issues/2/labels ${LABEL}`, ...asked(2)]);
    expect(failures()).toEqual([]);
  });

  it("asks reviewers for a suspected bug", async () => {
    world.tirion = ({ cwd }) => {
      write(cwd, TEST_FILE, "kills BUG\n");
      return DONE;
    };
    await audit("weak\n");
    expect(world.ledger.parked()).toMatchObject([{ reason: expect.stringContaining("suspected bug") as string }]);
    expect(world.gh.pulls).toMatchObject([{ state: "OPEN", labels: ["night-audit"], reviewers: ["mona", "team:core"] }]);
  });

  it("asks reviewers when an error that is not tried again left the pull request open", async () => {
    world.gh.queueMerges = true;
    await audit("weak\n");
    expect(world.ledger.parked()).toMatchObject([{ reason: expect.stringContaining("not merged right away") as string }]);
    expect(world.gh.pulls).toMatchObject([{ state: "OPEN", reviewers: ["mona", "team:core"] }]);
  });

  it("asks nobody when the next try merges, and repeats no label", async () => {
    // The first call is for `main`.
    world.onAnalysis = (call) => {
      if (call === 2) throw new SonarError("unavailable", "SonarQube does not answer");
    };
    await audit("weak\n");
    expect(world.ledger.parked()).toEqual([]);
    expect(world.state.merges).toBe(1);
    expect(world.gh.posts).toEqual([`issues/1/labels ${LABEL}`]);
  });

  it("does not ask again when the step is tried again", async () => {
    // The pull request of the tests cannot be judged at first; that of the source fix waits from the first try on.
    world.onAnalysis = (call) => {
      if (call === 2) throw new SonarError("unavailable", "SonarQube does not answer");
    };
    await audit("weak\nfine smell\n");
    expect(world.gh.pulls.map(({ state }) => state)).toEqual(["MERGED", "OPEN"]);
    expect(world.gh.posts).toEqual([`issues/1/labels ${LABEL}`, `issues/2/labels ${LABEL}`, ...asked(2)]);
  });

  it("calls nothing with empty lists", async () => {
    const sha = await audit("weak\nfine smell\n", CONFIG);
    expect(world.gh.calls.filter((args) => args[0] === "api")).toEqual([]);
    expect(world.ledger.effectStatus(`${sha}:mutator:labels`).state).toBe("none");
    expect(world.ledger.effectStatus(`${sha}:analyst:reviewers`).state).toBe("none");
  });

  it("changes no decision when the names are wrong, and logs one redacted line per setting", async () => {
    const token = `ghp_${"a".repeat(20)}`;
    const sha = await audit("weak\nfine smell\n", `${CONFIG}pullRequests:\n  labels: [${token}]\n  reviewers: [nobody, mona]\n`);
    expect(world.ledger.parked()).toEqual([]);
    expect(world.ledger.status(`${sha}:gatekeeper`)).toMatchObject({ result: { pulls: [{ action: "merge" }, { action: "leave-pr" }] } });
    expect(world.gh.pulls).toMatchObject([{ state: "MERGED", labels: [] }, { state: "OPEN", labels: [], reviewers: ["mona"] }]);
    expect(failures()).toEqual([
      expect.stringMatching(/pullRequests\.labels to pull request #1: \[redacted\]: .*404/),
      expect.stringMatching(/pullRequests\.labels to pull request #2: \[redacted\]: .*404/),
      expect.stringMatching(/pullRequests\.reviewers to pull request #2: nobody: .*422/),
    ]);
    expect(world.lines.join("\n")).not.toContain(token);
    expect(world.clock.sleeps).toEqual([]);
  });

  it("tries again after a lost connection", async () => {
    const labels = world.gh.repoLabels;
    const has = labels.has.bind(labels);
    let calls = 0;
    labels.has = (label) => {
      calls += 1;
      if (calls === 1) throw new CommandError("gh api", "failed (1)", "error connecting to api.github.com\ncheck your connection");
      return has(label);
    };
    await audit("weak\n");
    expect(world.gh.pulls).toMatchObject([{ state: "MERGED", labels: ["night-audit"] }]);
    expect(world.clock.sleeps).toEqual([15_000]);
    expect(failures()).toEqual([]);
  });
});
