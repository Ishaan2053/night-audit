import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runDrillCommand } from "../../src/cli/drill.ts";
import { runRun } from "../../src/cli/run.ts";
import { runDrill } from "../../src/drill/drill.ts";
import { createFixture, FIXTURE_REPO, fixtureGh, fixtureOverrides } from "../../src/drill/fixture.ts";
import { pullsFromBranch } from "../../src/git/github.ts";
import { LEDGER_FILE } from "../../src/ledger/ledger.ts";
import { readLedger } from "../../src/ledger/view.ts";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(realpathSync(tmpdir()), "nightaudit-drill-test-"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

function collect() {
  const [out, err]: [string[], string[]] = [[], []];
  return { out, err, output: { out: (line: string) => out.push(line), err: (line: string) => err.push(line) } };
}

describe("nightaudit drill", { timeout: 120_000 }, () => {
  it("kills a real process in the Fixer stage and finds nothing twice", async () => {
    const { out, err, output } = collect();
    const code = await runDrillCommand(dir, {}, {}, output, "ignore");
    expect([code, err]).toEqual([0, []]);
    const text = out.join("\n");
    expect(text).toMatch(/kill -9 \d+ during \w{7} fixer/);
    expect(text.match(/^PASS {2}/gm)).toHaveLength(5);
    expect(text).toContain("1 on GitHub, 1 in the ledger");
    expect(out.at(-1)).toBe("Drill: PASS");
  });

  it("fails when the run ends before it can be killed", async () => {
    const clone = await createFixture(dir);
    const target = { dir: clone, repo: FIXTURE_REPO, gh: fixtureGh(dir), killAfterMs: 0, timeoutMs: 10_000, stdio: "ignore", log: () => undefined } as const;
    await expect(runDrill({ ...target, runArgs: ["--eval", "0"] })).rejects.toThrow("ended before it could be killed");
  });

  it("needs a config in a real repository", async () => {
    const { err, output } = collect();
    expect(await runDrillCommand(dir, {}, { repo: "." }, output, "ignore")).toBe(1);
    expect(err).toEqual([expect.stringContaining("nightaudit drill: Invalid nightaudit.yml")]);
  });

  it("has a script that starts it", () => {
    const script = fileURLToPath(new URL("../../scripts/pull-the-plug.sh", import.meta.url));
    expect(execFileSync(script, ["--help"], { encoding: "utf8", timeout: 20_000 })).toContain("drill [--repo <value>]");
  });
});

describe("the fixture of the drill", () => {
  it("has one commit that needs the Fixer and one pull request", async () => {
    const clone = await createFixture(dir);
    const { err, output } = collect();
    expect(await runRun(clone, {}, {}, output, fixtureOverrides(dir, 0))).toBe(0);
    expect(err).toEqual([]);
    const ledger = readLedger(join(clone, LEDGER_FILE));
    expect([ledger.parked(), ledger.queue()]).toEqual([[], []]);
    const branch = `nightaudit/${(ledger.lastAuditedSha() ?? "").slice(0, 7)}-mutator`;
    expect(await pullsFromBranch(fixtureGh(dir), FIXTURE_REPO, branch)).toMatchObject([{ number: 1, state: "MERGED" }]);
  });

  it("has a GitHub that would not prevent a duplicate", async () => {
    await createFixture(dir);
    const gh = fixtureGh(dir);
    for (let count = 0; count < 2; count += 1) await gh(["pr", "create", "--head", "main"]);
    expect(await pullsFromBranch(gh, FIXTURE_REPO, "main")).toHaveLength(2);
    await expect(gh(["pr", "view", "9"])).rejects.toThrow("no answer for gh pr view 9");
  });
});
