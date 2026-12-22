import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { TirionParkReason } from "../../src/tirion/run.ts";
import { TempFork } from "../replay/fork.ts";
import { CONFIG, isRepairPrompt, parked, redUntilRepaired, SOURCE_FILE, TEST_FILE, World, write } from "./world.ts";

const DETAIL = "incomplete: recovery_exhausted";
const ISSUE = "fine smell\n";
const MUTANT = "weak\n";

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

/** Audits a commit with this source. Returns the result of the Fixer, if it finished. */
async function audit(source: string): Promise<unknown> {
  fork.pushToOrigin(SOURCE_FILE, source);
  const sha = fork.clone.run("rev-parse", "HEAD");
  expect(await world.run()).toEqual({ code: 0, err: [] });
  const status = world.ledger.status(`${sha}:fixer`);
  return status.state === "done" ? status.result : undefined;
}

/** Tirion does its usual work, or only its repairs, and then ends like this. */
function endsWith(reason: TirionParkReason, onlyRepairs = false): void {
  const work = world.tirion;
  world.tirion = async (request, prompt, call) => {
    const run = await work(request, prompt, call);
    return onlyRepairs && !isRepairPrompt(prompt) ? run : parked(reason, DETAIL);
  };
}

function acceptedLines(): string[] {
  return world.lines.filter((line) => line.includes("Tirion's own check had failed"));
}

function reasons(): string {
  return world.ledger.parked().map(({ reason }) => reason).join("\n");
}

describe("a Tirion run whose own check still failed", () => {
  it.each([
    ["issues", ISSUE, "analyst"],
    ["mutants", MUTANT, "mutator"],
  ])("is ready when the checks of %s pass, and the log says so once", async (_name, source, fixer) => {
    endsWith("unverified");
    expect(await audit(source)).toMatchObject({ fixes: expect.arrayContaining([expect.objectContaining({ source: fixer, state: "ready" })]) as unknown });
    expect(world.gh.pulls).toHaveLength(1);
    expect(acceptedLines()).toEqual([expect.stringContaining(`the ${fixer} fix: Tirion's own check had failed, but Night Audit's checks passed`)]);
  });

  it.each([
    ["issues", ISSUE, "test/glob.spec.ts", "Tirion changed more than the allowed lines: test/glob.spec.ts"],
    ["mutants", MUTANT, "src/other.ts", "Tirion changed files that are not tests: src/other.ts"],
  ])("is parked by the guard of %s after a change elsewhere", async (_name, source, path, reason) => {
    const work = world.tirion;
    world.tirion = async (request, prompt, call) => {
      await work(request, prompt, call);
      write(request.cwd, path, "more\n");
      return parked("unverified", DETAIL);
    };
    await audit(source);
    expect(reasons()).toContain(reason);
    expect(world.gh.pulls).toEqual([]);
    expect(acceptedLines()).toEqual([]);
  });

  it.each([
    ["issues", ISSUE],
    ["mutants", MUTANT],
  ])("is parked with Tirion's reason without a change for %s", async (_name, source) => {
    world.tirion = () => parked("unverified", DETAIL);
    await audit(source);
    expect(reasons()).toContain(`Tirion stopped (unverified): ${DETAIL}`);
    expect(world.requests).toHaveLength(1);
  });

  it("is accepted as a repair when the checks pass", async () => {
    redUntilRepaired(world, "ci");
    endsWith("unverified", true);
    await audit(MUTANT);
    expect(world.state).toMatchObject({ merges: 1, tirionCalls: ["mutants", "repair"] });
    expect(acceptedLines()).toEqual([expect.stringContaining("the repair of the mutator fix")]);
  });

  it("is not a repair without a change", async () => {
    redUntilRepaired(world, "ci");
    const work = world.tirion;
    world.tirion = (request, prompt, call) => (isRepairPrompt(prompt) ? parked("unverified", DETAIL) : work(request, prompt, call));
    await audit(MUTANT);
    expect(reasons()).toContain(`(one repair was tried: Tirion stopped (unverified): ${DETAIL})`);
  });
});

describe("any other Tirion run that stopped", () => {
  // `runTirion` reports `step_limit` as `budget_cap`.
  it.each(
    (["permission_fail", "budget_cap", "failed"] as const).flatMap((reason) => [
      [reason, "issues", ISSUE] as const,
      [reason, "mutants", MUTANT] as const,
    ]),
  )("is parked with %s, whatever it changed for %s", async (reason, _name, source) => {
    endsWith(reason);
    await audit(source);
    expect(reasons()).toContain(`Tirion stopped (${reason}): ${DETAIL}`);
    expect(world.gh.pulls).toEqual([]);
    expect(world.fileAt("main", TEST_FILE)).toBe("");
  });
});
