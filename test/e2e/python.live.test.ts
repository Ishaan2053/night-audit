import { cpSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runRun } from "../../src/cli/run.ts";
import { createFixture, fixtureGh, fixtureOverrides } from "../../src/drill/fixture.ts";
import { openGit, type Git } from "../../src/git/command.ts";
import { touchedPaths } from "../../src/git/diff.ts";
import { changedFiles } from "../../src/git/history.ts";
import { LEDGER_FILE } from "../../src/ledger/ledger.ts";
import { readLedger } from "../../src/ledger/view.ts";
import { isLive, mergeCommitOf } from "./live.ts";

const FIXTURE = join(import.meta.dirname, "../fixtures/py-sample");
const MINUTE_MS = 60_000;

/** Puts py-sample on `main` as one commit, in place of the files of the drill. */
async function commitPySample(git: Git): Promise<string> {
  await git.run(["rm", "--quiet", "-r", "src", "test"]);
  cpSync(FIXTURE, git.dir, { recursive: true });
  await git.run(["add", "--all"]);
  await git.run(["commit", "--quiet", "--no-gpg-sign", "--message", "feat: discounts and free shipping"]);
  await git.run(["push", "--quiet", "origin", "main"]);
  return (await git.run(["rev-parse", "HEAD"])).trim();
}

// The Python adapter (pytest, mutmut from PyPI) and Tirion are real. GitHub and SonarQube are fakes.
describe.skipIf(!isLive)("acceptance (b): py-sample through the Python adapter", () => {
  let dir: string;
  beforeAll(() => {
    dir = mkdtempSync(join(realpathSync(tmpdir()), "nightaudit-e2e-"));
  });
  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("has Tirion kill the mutants that the weak test misses", { timeout: 30 * MINUTE_MS }, async () => {
    const git = openGit(await createFixture(dir));
    const sha = await commitPySample(git);
    const { sonar } = fixtureOverrides(dir, 0).services ?? {};
    if (sonar === undefined) throw new Error("the fixture has no SonarQube");
    // Only what Tirion and Python need: no GitHub, SonarQube or Slack secret.
    const env = Object.fromEntries(["PATH", "HOME", "TIRION_HOME"].map((name) => [name, process.env[name]]));
    const output = { out: (line: string) => { console.log(line); }, err: (line: string) => { console.error(line); } };

    expect(await runRun(git.dir, env, {}, output, { gh: fixtureGh(dir), services: { sonar } })).toBe(0);

    const ledger = readLedger(join(git.dir, LEDGER_FILE));
    expect(ledger.parked()).toEqual([]);
    const survivor = { file: "src/py_sample/__init__.py", line: 8, status: "survived" };
    expect(ledger.status(`${sha}:mutator`)).toMatchObject({
      state: "done",
      result: { counts: { survived: 2 }, survivors: [survivor, survivor] },
    });
    expect(ledger.status(`${sha}:fixer`)).toMatchObject({
      result: { fixes: expect.arrayContaining([expect.objectContaining({ source: "mutator", state: "ready", unkilled: [] })]) as unknown },
    });
    expect(ledger.status(`${sha}:gatekeeper`)).toMatchObject({ state: "done", result: { pulls: [{ source: "mutator", action: "merge" }] } });

    const mergeCommit = mergeCommitOf(ledger, sha);
    await git.run(["fetch", "--quiet", "origin"]);
    const merged = touchedPaths(await changedFiles(git, mergeCommit));
    expect(merged.length).toBeGreaterThan(0);
    expect(merged.filter((path) => !path.startsWith("tests/"))).toEqual([]);
  });
});
