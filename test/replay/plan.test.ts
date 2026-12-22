import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Git } from "../../src/git/command.ts";
import { openLedger } from "../../src/ledger/ledger.ts";
import { planReplay, type PlanOptions, type ReplayPlan } from "../../src/replay/plan.ts";
import { replay, REPLAY_LEDGER_FILE } from "../../src/replay/replay.ts";
import { FakeClock, TempFork } from "./fork.ts";

let fork: TempFork;
beforeEach(() => {
  fork = new TempFork();
});
afterEach(() => {
  fork.remove();
});

const ledgerPath = (): string => join(fork.clone.dir, REPLAY_LEDGER_FILE);

function plan(options: Partial<PlanOptions> = {}): Promise<ReplayPlan> {
  return planReplay({
    git: fork.clone.git,
    ledgerPath: ledgerPath(),
    mainBranch: "main",
    source: { upstream: "upstream/main", from: fork.base },
    scope: { include: ["src/**"], exclude: [] },
    ...options,
  });
}

/** `nightaudit replay --once` */
async function replayOnce(git: Git = fork.clone.git): Promise<void> {
  const clock = new FakeClock();
  const ledger = openLedger(ledgerPath(), { now: () => clock.now() });
  const source = { upstream: "upstream/main", from: fork.base };
  try {
    await replay({ git, ledger, clock, log: () => undefined, mainBranch: "main", source, count: 1, intervalMs: 1 });
  } finally {
    ledger.close();
  }
}

function commitUpstream(path: string, contents: string, message: string): string {
  fork.upstream.write(path, contents);
  return fork.upstream.commit(message);
}

/** Everything that a plan must leave as it was. */
function traces(): unknown {
  return {
    origin: fork.clone.run("--git-dir", fork.origin, "for-each-ref"),
    ledger: existsSync(ledgerPath()) ? readFileSync(ledgerPath(), "hex") : undefined,
    directory: existsSync(join(fork.clone.dir, ".nightaudit")),
    branches: fork.clone.run("for-each-ref", "refs/heads"),
    worktrees: fork.clone.run("worktree", "list", "--porcelain"),
    head: fork.clone.run("symbolic-ref", "HEAD"),
    status: fork.clone.run("status", "--porcelain"),
  };
}

describe("planReplay", () => {
  it("has a row per commit with its code in scope and how it applies", async () => {
    fork.pushToOrigin("a.txt", "fork\n");
    fork.pushToOrigin("b", "b\n");
    const code = commitUpstream("src/a.ts", "1\n2\n3\n", "code");
    const docs = commitUpstream("README.md", "docs\n", "docs");
    const conflict = commitUpstream("a.txt", "two\n", "conflict");
    const present = fork.addUpstream("b");
    const later = commitUpstream("src/a.ts", "1\ntwo\n3\n", "builds on code");
    const before = traces();
    expect(await plan()).toEqual({
      applied: 0,
      skipped: 0,
      commits: [
        { sha: code, subject: "code", files: 1, lines: 3, pick: "clean" },
        { sha: docs, subject: "docs", files: 0, lines: 0, pick: "clean" },
        { sha: conflict, subject: "conflict", files: 0, lines: 0, pick: "does not apply cleanly: a.txt" },
        { sha: present, subject: "add b", files: 0, lines: 0, pick: "changes nothing on this branch" },
        { sha: later, subject: "builds on code", files: 1, lines: 1, pick: "clean" },
      ],
    });
    expect(traces()).toEqual(before);
    expect(existsSync(ledgerPath())).toBe(false);
  });

  it("does not count deleted files", async () => {
    commitUpstream("src/a.ts", "1\n", "add");
    fork.upstream.run("rm", "--quiet", "src/a.ts");
    fork.upstream.commit("delete");
    expect((await plan()).commits).toMatchObject([{ files: 1 }, { subject: "delete", files: 0, lines: 0, pick: "clean" }]);
  });

  it("does not count excluded files", async () => {
    fork.addUpstream("src/generated/api.ts");
    fork.upstream.write("src/generated/api.ts", "1\n2\n");
    commitUpstream("src/a.ts", "1\n", "both");
    const scope = { include: ["src/**"], exclude: ["src/generated/**"] };
    expect((await plan({ scope })).commits).toMatchObject([
      { subject: "add src/generated/api.ts", files: 0, lines: 0, pick: "clean" },
      { subject: "both", files: 1, lines: 1, pick: "clean" },
    ]);
  });

  it("leaves out what was replayed, remembers the source and works while a replay is alive", async () => {
    fork.pushToOrigin("a.txt", "fork\n");
    commitUpstream("a.txt", "two\n", "conflict");
    commitUpstream("src/a.ts", "1\n", "code");
    await replayOnce();
    const left = commitUpstream("src/a.ts", "2\n", "more code");
    const before = traces();
    const alive = openLedger(ledgerPath());
    try {
      expect(await plan({ source: {} })).toMatchObject({ applied: 1, skipped: 1, commits: [{ sha: left, pick: "clean" }] });
    } finally {
      alive.close();
    }
    expect(traces()).toEqual(before);
  });

  it("counts a commit as applied that was pushed but not recorded", async () => {
    fork.addUpstream("b");
    const { git } = fork.clone;
    const dying: Git = {
      dir: git.dir,
      run: (args) => {
        if (args[1] === "remove" && fork.subjects().length > 1) throw new Error("killed");
        return git.run(args);
      },
    };
    await expect(replayOnce(dying)).rejects.toThrow("killed");
    expect(await plan()).toEqual({ applied: 1, skipped: 0, commits: [] });
  });

  it("starts over when a replay pushes a commit meanwhile", async () => {
    commitUpstream("src/a.ts", "1\n", "code");
    const later = commitUpstream("src/a.ts", "2\n", "builds on code");
    const { git } = fork.clone;
    let fetches = 0;
    const racing: Git = {
      dir: git.dir,
      run: async (args) => {
        // Between the first reading of the ledger and the one after the fetch.
        if (args[0] === "fetch" && fetches++ === 0) await replayOnce();
        return git.run(args);
      },
    };
    expect(await plan({ git: racing })).toMatchObject({ applied: 1, commits: [{ sha: later, pick: "clean" }] });
    expect(fetches).toBe(3);
  });

  it("cleans up when a pick fails", async () => {
    commitUpstream("src/a.ts", "1\n", "code");
    await replayOnce();
    commitUpstream("src/a.ts", "2\n", "more code");
    fork.clone.run("config", "user.name", "");
    const before = traces();
    await expect(plan()).rejects.toThrow("git cherry-pick failed");
    expect(traces()).toEqual(before);
  });

  it("warns when main does not have the start commit and still plans", async () => {
    const b = fork.addUpstream("b");
    const c = fork.addUpstream("c");
    expect(await plan({ source: { upstream: "upstream/main", from: b } })).toEqual({
      applied: 0,
      skipped: 0,
      warning: expect.stringMatching(new RegExp(`^main does not contain ${b.slice(0, 7)}\\. .*Did you mean ${fork.base.slice(0, 7)}, its parent\\?$`)) as string,
      commits: [{ sha: c, subject: "add c", files: 0, lines: 0, pick: "clean" }],
    });
  });

  it("needs a source when there is no ledger", async () => {
    await expect(plan({ source: {} })).rejects.toThrow("needs --upstream");
    expect(existsSync(join(fork.clone.dir, ".nightaudit"))).toBe(false);
  });
});
