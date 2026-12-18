import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Git } from "../../src/git/command.ts";
import type { EffectKey } from "../../src/ledger/entries.ts";
import { openLedger, type Ledger } from "../../src/ledger/ledger.ts";
import { isRepairOf, isRetriedFix, pushFix } from "../../src/pipeline/push-fix.ts";
import type { PipelineDeps, StageContext } from "../../src/pipeline/types.ts";
import { FakeClock } from "../replay/fork.ts";

const SHA = "c0ffee1".padEnd(40, "0");
const OLD = "0ld0ld0".padEnd(40, "1");
const NEW = "aea4ea4".padEnd(40, "2");
const BRANCH = "nightaudit/c0ffee1-analyst";

/** A remote with one branch head, and every command that was run. */
class FakeRemote implements Git {
  readonly dir = "/repo";
  readonly calls: string[][] = [];
  head: string | undefined;

  constructor(head?: string) {
    this.head = head;
  }

  run(args: readonly string[]): Promise<string> {
    this.calls.push([...args]);
    if (args[0] === "ls-remote") return Promise.resolve(this.head === undefined ? "" : `${this.head}\trefs/heads/${BRANCH}\n`);
    const target = args.at(-1) ?? "";
    this.head = target.slice(0, target.indexOf(":"));
    return Promise.resolve("");
  }

  get pushes(): string[][] {
    return this.calls.filter((args) => args.includes("push"));
  }
}

let dir: string;
let ledger: Ledger;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "push-fix-"));
  ledger = openLedger(join(dir, "ledger.jsonl"));
});
afterEach(() => {
  ledger.close();
  rmSync(dir, { recursive: true, force: true });
});

function contextOf(git: Git): StageContext {
  const deps = { git, ledger, clock: new FakeClock(), log: () => undefined } as unknown as PipelineDeps;
  return { deps, sha: SHA, key: `${SHA}:gatekeeper`, attempt: 1 };
}

/** Records a push effect, as an earlier run did. */
async function pushed(key: EffectKey, head: string): Promise<void> {
  await ledger.once(key, () => ({ head }), () => ({ happened: false }));
}

const fix = (head: string, branch = BRANCH): { source: "analyst"; branch: string; head: string } => ({ source: "analyst", branch, head });

describe("pushing a fix", () => {
  it("pushes the new head of a retried fix with a lease on the head that ls-remote returned", async () => {
    await pushed(`${SHA}:analyst:push:${OLD.slice(0, 7)}`, OLD);
    const remote = new FakeRemote(OLD);
    const context = contextOf(remote);
    await pushFix(context, fix(NEW));
    expect(remote.pushes).toEqual([
      ["-c", "core.hooksPath=/dev/null", "push", "--quiet", `--force-with-lease=refs/heads/${BRANCH}:${OLD}`, "origin", `${NEW}:refs/heads/${BRANCH}`],
    ]);
    expect(ledger.effectStatus(`${SHA}:analyst:push:aea4ea4`)).toMatchObject({ state: "done", result: { head: NEW } });
    expect(isRetriedFix(context, fix(NEW))).toBe(true);
  });

  it("pushes a first head without force", async () => {
    const remote = new FakeRemote();
    const context = contextOf(remote);
    await pushFix(context, fix(NEW));
    expect(remote.pushes).toEqual([["-c", "core.hooksPath=/dev/null", "push", "--quiet", "origin", `${NEW}:refs/heads/${BRANCH}`]]);
    expect(isRetriedFix(context, fix(NEW))).toBe(false);
  });

  it("does not push again after a restart, also when the push was not recorded", async () => {
    const remote = new FakeRemote(OLD);
    await pushFix(contextOf(remote), fix(NEW));
    await pushFix(contextOf(remote), fix(NEW));
    expect(remote.pushes).toHaveLength(1);

    // Killed after the push, before it was recorded.
    const killed: EffectKey = `${SHA}:analyst:push-repair:${OLD.slice(0, 7)}`;
    await expect(ledger.once(killed, () => Promise.reject(new Error("killed")), () => ({ happened: false }))).rejects.toThrow("killed");
    remote.head = OLD;
    await pushFix(contextOf(remote), fix(OLD), "push-repair");
    expect(remote.pushes).toHaveLength(1);
    expect(ledger.effectStatus(killed)).toMatchObject({ state: "done", result: { head: OLD } });
  });

  it("counts a push of the old key form for its own head, and not for another", async () => {
    await pushed(`${SHA}:analyst:push`, OLD);
    const remote = new FakeRemote(OLD);
    await pushFix(contextOf(remote), fix(OLD));
    expect(remote.calls).toEqual([]);
    await pushFix(contextOf(remote), fix(NEW));
    expect(remote.pushes).toHaveLength(1);
    expect(isRetriedFix(contextOf(remote), fix(NEW))).toBe(true);
  });

  it("refuses to replace a branch outside nightaudit/", async () => {
    const remote = new FakeRemote(OLD);
    await expect(pushFix(contextOf(remote), fix(NEW, "main"))).rejects.toThrow("refusing to force-push main");
    expect(remote.pushes).toEqual([]);
  });
});

describe("a recorded repair", () => {
  it("belongs to the head that was pushed before it, not to the head of a retry", async () => {
    const context = contextOf(new FakeRemote());
    await pushed(`${SHA}:analyst:push`, OLD);
    await ledger.once(`${SHA}:analyst:repair`, () => ({ state: "refused" }), () => ({ happened: false }));
    expect(isRepairOf(context, fix(OLD))).toBe(true);
    await pushed(`${SHA}:analyst:push:aea4ea4`, NEW);
    expect(isRepairOf(context, fix(NEW))).toBe(false);
  });
});
