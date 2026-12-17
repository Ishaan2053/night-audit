import { homedir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { openGit } from "../../src/git/command.ts";
import { touchedPaths } from "../../src/git/diff.ts";
import { changedFiles } from "../../src/git/history.ts";
import { LEDGER_FILE } from "../../src/ledger/ledger.ts";
import { readLedger } from "../../src/ledger/view.ts";
import type { MutatorResult } from "../../src/pipeline/types.ts";
import { REPLAY_LEDGER_FILE } from "../../src/replay/replay.ts";
import { isLive, mergeCommitOf, nightaudit } from "./live.ts";

const UFO = process.env["NIGHTAUDIT_UFO_DIR"] ?? join(homedir(), "code/forks/ufo");
/** fix(withoutBase): collapse leading slashes (#335) */
const FIX = "5cd9e676711af3f4e4b5398ddf6ca8d52c1c7e1f";
const PARENT = "a7b94e69ff6159de8ddfd4940c90db4708c0d67e";
const MINUTE_MS = 60_000;

/** The commit on the fork's `main` that replays the fix. */
function replayed(): string | undefined {
  const status = readLedger(join(UFO, REPLAY_LEDGER_FILE)).status(`${FIX}:replay`);
  return status.state === "done" ? (status.result as { commit: string }).commit : undefined;
}

// Everything is real: it pushes to the fork, opens and merges a pull request, and posts to Slack when
// the webhook is set. Started again, it does not repeat any of this and checks the earlier result.
describe.skipIf(!isLive)("acceptance (a): the ufo fork", () => {
  it("audits the replayed fix, and Tirion's test is merged", { timeout: 130 * MINUTE_MS }, async () => {
    if (replayed() === undefined) {
      const args = ["replay", "--upstream", "upstream/main", "--from", PARENT, "--once"];
      expect(await nightaudit(args, UFO, 10 * MINUTE_MS)).toBe(0);
    }
    const sha = replayed();
    if (sha === undefined) throw new Error("the fix was not replayed");
    expect(await nightaudit(["run"], UFO, 110 * MINUTE_MS)).toBe(0);

    const ledger = readLedger(join(UFO, LEDGER_FILE));
    expect(ledger.parked().filter((step) => step.sha === sha)).toEqual([]);
    const mutator = ledger.status(`${sha}:mutator`);
    if (mutator.state !== "done") throw new Error(`the mutator is ${mutator.state}`);
    const { counts, survivors } = mutator.result as unknown as MutatorResult;
    // PLAN.md says 17: that counts the unchanged line 328 too, which is context in the diff.
    expect(counts).toMatchObject({ killed: 4, survived: 1, errors: 0 });
    expect(survivors).toMatchObject([{ file: "src/utils.ts", line: 333, mutator: "Regex" }]);

    const gatekeeper = ledger.status(`${sha}:gatekeeper`);
    const reason = "CI and the quality gate passed, and only tests changed";
    expect(gatekeeper).toMatchObject({ state: "done", result: { pulls: [{ source: "mutator", action: "merge", reason }] } });

    const git = openGit(UFO);
    await git.run(["fetch", "--quiet", "origin"]);
    const mergeCommit = mergeCommitOf(ledger, sha);
    const merged = touchedPaths(await changedFiles(git, mergeCommit));
    expect(merged.length).toBeGreaterThan(0);
    expect(merged.filter((path) => !path.startsWith("test/"))).toEqual([]);

    const reports = ledger.entries().filter((entry) => entry.type === "effect" && entry.state === "done" && /:reporter:report-/.test(entry.key));
    expect(reports.length).toBeGreaterThan(0);
    expect(await git.run(["ls-tree", "--name-only", "origin/main", "reports/"])).toMatch(/reports\/\d{4}-\d{2}-\d{2}\.md/);
  });
});
