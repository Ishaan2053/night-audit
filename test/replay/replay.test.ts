import { chmodSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Git } from "../../src/git/command.ts";
import { readCommit } from "../../src/git/history.ts";
import { openLedger } from "../../src/ledger/ledger.ts";
import { readLedger } from "../../src/ledger/view.ts";
import { replay, REPLAY_LEDGER_FILE, type ReplayOptions, type ReplaySummary } from "../../src/replay/replay.ts";
import { FakeClock, TempFork } from "./fork.ts";

const MINUTE = 60_000;

let fork: TempFork;
let clock: FakeClock;
let log: string[];
beforeEach(() => {
  fork = new TempFork();
  clock = new FakeClock();
  log = [];
});
afterEach(() => {
  fork.remove();
});

const ledgerPath = (): string => join(fork.clone.dir, REPLAY_LEDGER_FILE);

/** One `nightaudit replay` process: the ledger is opened and closed again. */
async function run(options: Partial<ReplayOptions> = {}): Promise<ReplaySummary> {
  const ledger = openLedger(ledgerPath(), { now: () => clock.now() });
  try {
    return await replay({
      git: fork.clone.git,
      ledger,
      clock,
      log: (line) => log.push(line),
      mainBranch: "main",
      source: { upstream: "upstream/main", from: fork.base },
      count: 10,
      intervalMs: 20 * MINUTE,
      ...options,
    });
  } finally {
    ledger.close();
  }
}

/** Runs `after` once, when the first `git push` has succeeded. */
function afterPush(after: () => void): Git {
  const { git } = fork.clone;
  return {
    dir: git.dir,
    run: (args) => {
      // Pushes run in the worktree, so watch for its removal, which follows them.
      if (args[0] === "worktree" && args[1] === "remove" && fork.subjects().length > 1) after();
      return git.run(args);
    },
  };
}

describe("replay", () => {
  it("pushes one upstream commit per interval and stops after the count", async () => {
    for (const name of ["b", "c", "d", "e"]) fork.addUpstream(name);
    const seen: number[] = [];
    clock.onSleep = () => seen.push(fork.subjects().length);
    expect(await run({ count: 3 })).toEqual({ applied: 3, skipped: 0, unscoped: 0 });
    expect(fork.subjects()).toEqual(["base", "add b", "add c", "add d"]);
    expect(clock.sleeps).toEqual([20 * MINUTE, 20 * MINUTE]);
    expect(seen).toEqual([2, 3]);
  });

  it("keeps the author and names the original commit", async () => {
    const sha = fork.addUpstream("b", "--author=Bob <bob@example.com>", "-m", "Co-authored-by: Claude <noreply@anthropic.com>");
    await run();
    const commit = await readCommit(fork.clone.git, "refs/remotes/origin/main");
    expect(commit).toMatchObject({ author: { name: "Bob" }, coAuthors: [{ name: "Claude" }] });
    expect(fork.clone.run("log", "-1", "--format=%B", "origin/main")).toContain(`(cherry picked from commit ${sha})`);
    expect(readLedger(ledgerPath()).status(`${sha}:replay`)).toMatchObject({ state: "done", result: { commit: commit.sha } });
  });

  it("continues after the last commit and remembers the source", async () => {
    fork.addUpstream("b");
    await run();
    fork.addUpstream("c");
    expect(await run({ source: {} })).toEqual({ applied: 1, skipped: 0, unscoped: 0 });
    expect(await run({ source: {} })).toEqual({ applied: 0, skipped: 0, unscoped: 0 });
    expect(fork.subjects()).toEqual(["base", "add b", "add c"]);
  });

  it("records commits that do not apply and moves on without waiting", async () => {
    fork.pushToOrigin("a.txt", "fork\n");
    fork.pushToOrigin("b", "b\n");
    fork.upstream.write("a.txt", "two\n");
    const conflict = fork.upstream.commit("conflict");
    const present = fork.addUpstream("b");
    fork.addUpstream("c");
    expect(await run({ count: 1 })).toEqual({ applied: 1, skipped: 2, unscoped: 0 });
    expect(clock.sleeps).toEqual([]);
    expect(fork.subjects().at(-1)).toBe("add c");
    expect(readLedger(ledgerPath()).parked()).toMatchObject([
      { sha: conflict, reason: "does not apply cleanly: a.txt" },
      { sha: present, reason: "changes nothing on this branch" },
    ]);
    expect(await run()).toEqual({ applied: 0, skipped: 0, unscoped: 0 });
  });

  it("replays a merge as one commit", async () => {
    fork.upstream.run("switch", "--quiet", "--create", "feature");
    fork.addUpstream("b");
    fork.addUpstream("c");
    fork.upstream.run("switch", "--quiet", "main");
    fork.upstream.run("merge", "--quiet", "--no-ff", "-m", "Merge feature", "feature");
    expect(await run()).toEqual({ applied: 1, skipped: 0, unscoped: 0 });
    expect(fork.subjects()).toEqual(["base", "Merge feature"]);
    expect(fork.clone.run("ls-tree", "--name-only", "origin/main")).toBe("a.txt\nb\nc");
  });

  it("leaves the user's checkout alone", async () => {
    fork.addUpstream("b");
    fork.clone.write("a.txt", "unsaved work\n");
    await run();
    expect(fork.clone.run("rev-parse", "main")).toBe(fork.base);
    expect(fork.clone.run("status", "--porcelain", "--untracked-files=no")).toBe("M a.txt");
  });

  it("does not push again after it died between the push and recording it", async () => {
    fork.addUpstream("b");
    const dying = afterPush(() => {
      throw new Error("killed");
    });
    await expect(run({ git: dying })).rejects.toThrow("killed");
    expect(fork.subjects()).toEqual(["base", "add b"]);
    expect(await run()).toEqual({ applied: 1, skipped: 0, unscoped: 0 });
    expect(fork.subjects()).toEqual(["base", "add b"]);
  });

  it("tries again when the remote is away, without losing the commit", async () => {
    fork.addUpstream("b");
    const away = `${fork.origin}-away`;
    renameSync(fork.origin, away);
    clock.onSleep = () => {
      if (clock.sleeps.length === 2) renameSync(away, fork.origin);
    };
    expect(await run()).toEqual({ applied: 1, skipped: 0, unscoped: 0 });
    expect(clock.sleeps).toEqual([15_000, 60_000]);
    expect(log[0]).toContain("trying again in 15 s");
    expect(fork.subjects()).toEqual(["base", "add b"]);
  });

  it("gives up when the push keeps failing and can be started again", async () => {
    fork.addUpstream("b");
    const hook = join(fork.origin, "hooks", "pre-receive");
    writeFileSync(hook, "#!/bin/sh\nexit 1\n");
    chmodSync(hook, 0o755);
    await expect(run()).rejects.toThrow("git push failed");
    expect(clock.sleeps).toHaveLength(3);
    writeFileSync(hook, "#!/bin/sh\nexit 0\n");
    expect(await run()).toEqual({ applied: 1, skipped: 0, unscoped: 0 });
  });

  describe("with skipUnscoped", () => {
    const skipUnscoped = { include: ["src/**"], exclude: ["src/generated/**"] };
    let docs: string;
    beforeEach(() => {
      docs = fork.addUpstream("README.md");
      fork.addUpstream("src/a.ts");
    });
    const records = (sha: string): number =>
      readLedger(ledgerPath())
        .entries()
        .filter((entry) => entry.type === "step" && entry.key === `${sha}:replay`).length;

    it("leaves out a commit without code in scope, without waiting and without counting it", async () => {
      expect(await run({ count: 1, skipUnscoped })).toEqual({ applied: 1, skipped: 0, unscoped: 1 });
      expect(fork.subjects()).toEqual(["base", "add src/a.ts"]);
      expect(clock.sleeps).toEqual([]);
      expect(log[0]).toBe(`left out ${docs.slice(0, 7)} (no code in scope): add README.md`);
      expect(readLedger(ledgerPath()).parked()).toMatchObject([{ sha: docs, reason: "no code in scope" }]);
      const before = records(docs);
      expect(await run({ skipUnscoped })).toEqual({ applied: 0, skipped: 0, unscoped: 0 });
      expect(await run()).toEqual({ applied: 0, skipped: 0, unscoped: 0 });
      expect(records(docs)).toBe(before);
      expect(fork.subjects()).toEqual(["base", "add src/a.ts"]);
    });

    it("leaves out a commit that only deletes a file in scope", async () => {
      await run({ skipUnscoped });
      fork.upstream.run("rm", "--quiet", "src/a.ts");
      const deletion = fork.upstream.commit("delete src/a.ts");
      expect(await run({ source: {}, skipUnscoped })).toEqual({ applied: 0, skipped: 0, unscoped: 1 });
      expect(readLedger(ledgerPath()).status(`${deletion}:replay`)).toMatchObject({ state: "parked" });
    });

    it("leaves out a commit that changes only excluded files", async () => {
      await run({ skipUnscoped });
      const generated = fork.addUpstream("src/generated/api.ts");
      expect(await run({ source: {}, skipUnscoped })).toEqual({ applied: 0, skipped: 0, unscoped: 1 });
      expect(readLedger(ledgerPath()).parked().map(({ sha }) => sha)).toContain(generated);
    });

    it("replays both without the option", async () => {
      expect(await run()).toEqual({ applied: 2, skipped: 0, unscoped: 0 });
      expect(fork.subjects()).toEqual(["base", "add README.md", "add src/a.ts"]);
    });
  });

  it("refuses a source that makes no sense, without remembering it", async () => {
    await expect(run({ source: {} })).rejects.toThrow("needs --upstream");
    const from = fork.base;
    await expect(run({ source: { upstream: "nowhere/main", from } })).rejects.toThrow("remotes: origin, upstream");
    await expect(run({ source: { upstream: "origin/main", from } })).rejects.toThrow("onto itself");
    await expect(run({ source: { upstream: "upstream/main", from: "--all" } })).rejects.toThrow("git rev-parse failed");
    fork.pushToOrigin("x", "x\n");
    const other = fork.clone.run("rev-parse", "main");
    await expect(run({ source: { upstream: "upstream/main", from: other } })).rejects.toThrow("is not a commit of");
    await expect(run({ source: {} })).rejects.toThrow("needs --upstream");
  });

  describe("start commit", () => {
    const short = (sha: string): string => sha.slice(0, 7);

    /** Puts an upstream commit on the fork's `main` as it is, with its history. */
    function pushUpstream(sha: string): void {
      fork.clone.run("fetch", "--quiet", "upstream");
      fork.clone.run("push", "--quiet", "origin", `${sha}:refs/heads/main`);
    }

    it("starts after a commit that main has as an ancestor", async () => {
      const b = fork.addUpstream("b");
      pushUpstream(b);
      fork.addUpstream("c");
      expect(await run({ source: { upstream: "upstream/main", from: b } })).toMatchObject({ applied: 1 });
      expect(fork.subjects()).toEqual(["base", "add b", "add c"]);
    });

    it("refuses a commit that main does not have, before any push, and names its parent", async () => {
      const b = fork.addUpstream("b");
      fork.addUpstream("c");
      await expect(run({ source: { upstream: "upstream/main", from: b } })).rejects.toThrow(
        `main does not contain ${short(b)}. --from names the last upstream commit that is already in main; ` +
          `the commits after it are replayed. Did you mean ${short(fork.base)}, its parent?`,
      );
      expect(fork.subjects()).toEqual(["base"]);
      await expect(run({ source: {} })).rejects.toThrow("needs --upstream");
    });

    it("names no parent that main does not have either", async () => {
      fork.addUpstream("b");
      const c = fork.addUpstream("c");
      fork.addUpstream("d");
      const error = await run({ source: { upstream: "upstream/main", from: c } }).catch((thrown: unknown) => thrown);
      expect(error).toBeInstanceOf(Error);
      expect((error as Error).message).toMatch(new RegExp(`^main does not contain ${short(c)}\\. .* are replayed\\.$`));
      expect(fork.subjects()).toEqual(["base"]);
    });

    it("starts after a commit that main has as a cherry-pick", async () => {
      const b = fork.addUpstream("b");
      fork.addUpstream("c");
      fork.clone.run("fetch", "--quiet", "upstream");
      fork.clone.run("cherry-pick", "-x", b);
      fork.clone.run("push", "--quiet", "origin", "main");
      expect(await run({ source: { upstream: "upstream/main", from: b } })).toMatchObject({ applied: 1 });
      expect(fork.subjects()).toEqual(["base", "add b", "add c"]);
    });

    it("is not checked again once a commit of the source was replayed", async () => {
      fork.addUpstream("b");
      await run({ count: 1 });
      fork.addUpstream("c");
      const checks: string[][] = [];
      const { git } = fork.clone;
      const watched: Git = {
        dir: git.dir,
        run: (args) => {
          if (args.includes("--is-ancestor")) checks.push([...args]);
          return git.run(args);
        },
      };
      expect(await run({ git: watched, source: {} })).toMatchObject({ applied: 1 });
      expect(checks).toEqual([]);
      expect(fork.subjects()).toEqual(["base", "add b", "add c"]);
    });
  });
});
