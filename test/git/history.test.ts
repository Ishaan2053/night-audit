import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { isAgentAuthored } from "../../src/git/authorship.ts";
import { changedFiles, commitsAfter, readCommit } from "../../src/git/history.ts";
import { touchedPaths } from "../../src/git/diff.ts";
import { TempRepo } from "./temp-repo.ts";

let repo: TempRepo;
beforeEach(() => {
  repo = new TempRepo();
});
afterEach(() => {
  repo.remove();
});

const lines = (...values: (string | number)[]): string => values.map((value) => `${String(value)}\n`).join("");

/** Merges a branch with two commits, one of them by an agent, into `main`. */
function mergeFeature(): string {
  repo.run("switch", "--quiet", "--create", "feature");
  repo.write("a.ts", lines(1));
  repo.commit("a", "--author=Bob <bob@example.com>");
  repo.write("b.ts", lines(1, 2));
  repo.commit("b\n\nCo-authored-by: Claude <noreply@anthropic.com>");
  repo.run("switch", "--quiet", "main");
  repo.write("main.ts", lines(1));
  repo.commit("on main");
  repo.run("merge", "--quiet", "--no-ff", "-m", "Merge feature", "feature");
  return repo.run("rev-parse", "HEAD");
}

describe("commitsAfter", () => {
  it("lists commits oldest first with a merge as one commit", async () => {
    const first = repo.commit("first");
    const merge = mergeFeature();
    const last = repo.commit("last");
    const onMain = repo.run("rev-parse", `${merge}^1`);
    expect(await commitsAfter(repo.git, first)).toEqual([onMain, merge, last]);
    expect(await commitsAfter(repo.git, last, "main")).toEqual([]);
  });

  it("fails for an unknown commit and never reads one as an option", async () => {
    repo.commit("first");
    await expect(commitsAfter(repo.git, "0123456789")).rejects.toThrow("git rev-list failed");
    await expect(commitsAfter(repo.git, "--all")).rejects.toThrow("git rev-list failed");
  });
});

describe("readCommit", () => {
  it("reads the author, subject and co-authors", async () => {
    const trailers = "Co-authored-by: Bob <bob@example.com>\nco-authored-by: BOB <Bob@example.com>\nCo-Authored-By: Jane <jane@example.com>";
    const sha = repo.commit(`Fix it\n\nBody.\n\n${trailers}`);
    expect(await readCommit(repo.git, sha)).toEqual({
      sha,
      subject: "Fix it",
      author: { name: "Jane", email: "jane@example.com" },
      coAuthors: [{ name: "Bob", email: "bob@example.com" }],
    });
  });

  it("credits everyone who wrote a merged commit", async () => {
    repo.commit("first");
    const commit = await readCommit(repo.git, mergeFeature());
    expect(commit).toMatchObject({ subject: "Merge feature", author: { name: "Jane" } });
    expect(commit.coAuthors.map(({ name }) => name).sort()).toEqual(["Bob", "Claude"]);
  });

  describe("with the line of autobuild.sh", () => {
    const BUILT = "Implemented by Tirion (headless) via autobuild.sh. Session: sess_1";

    it.each([
      ["as the whole body", `T1: Scaffold\n\n${BUILT}`],
      ["after other lines", `T1: Scaffold (#1)\n\n* T1: Scaffold\n\n${BUILT}\n\n* more`],
    ])("names Tirion as co-author: %s", async (_label, message) => {
      const commit = await readCommit(repo.git, repo.commit(message));
      expect(commit.coAuthors).toEqual([{ name: "Tirion", email: "" }]);
      expect(isAgentAuthored(commit)).toBe(true);
    });

    it("does not add Tirion to a trailer that names it", async () => {
      const sha = repo.commit(`T1: Scaffold\n\n${BUILT}\n\nCo-authored-by: tirion <tirion@example.com>`);
      expect((await readCommit(repo.git, sha)).coAuthors).toEqual([{ name: "tirion", email: "tirion@example.com" }]);
    });

    it.each([
      ["in the middle of a line", `Explain the log\n\nCommits say: ${BUILT}`],
      ["in the subject", BUILT],
    ])("takes the commit for a person's when the phrase is %s", async (_label, message) => {
      const commit = await readCommit(repo.git, repo.commit(message));
      expect(commit.coAuthors).toEqual([]);
      expect(isAgentAuthored(commit)).toBe(false);
    });

    it("credits Tirion once for a merge of several such commits", async () => {
      repo.commit("first");
      repo.run("switch", "--quiet", "--create", "ticket");
      repo.commit(`T1: Scaffold\n\n${BUILT}`);
      repo.commit("By hand\n\nTwo lines\nof text.", "--author=Bob <bob@example.com>");
      repo.commit(`T1: Scaffold again\n\n${BUILT}`);
      repo.run("switch", "--quiet", "main");
      repo.run("merge", "--quiet", "--no-ff", "-m", "Merge ticket", "-m", "Some\nbody.", "ticket");

      const commit = await readCommit(repo.git, repo.run("rev-parse", "HEAD"));
      expect(commit).toMatchObject({ subject: "Merge ticket", author: { name: "Jane" } });
      expect(commit.coAuthors.map(({ name }) => name).sort()).toEqual(["Bob", "Tirion"]);
      expect(isAgentAuthored(commit)).toBe(true);
    });
  });
});

describe("changedFiles", () => {
  it("returns added and modified lines only", async () => {
    repo.write("edit.ts", lines(1, 2, 3, 4, 5, 6, 7, 8));
    repo.write("shrink.ts", lines(1, 2, 3));
    repo.write("gone.ts", lines("x"));
    const first = repo.commit("first");
    repo.write("edit.ts", lines(1, "two", 3, 5, 6, 7, 8, 9, 10));
    repo.write("shrink.ts", lines(1, 3));
    repo.write("new.ts", lines(1, 2, 3));
    repo.write("image.png", Buffer.from([0, 1, 2, 0]));
    repo.run("rm", "--quiet", "gone.ts");
    const second = repo.commit("second");

    expect(await changedFiles(repo.git, second)).toEqual([
      { path: "edit.ts", status: "modified", ranges: [{ start: 2, end: 2 }, { start: 8, end: 9 }] },
      { path: "gone.ts", status: "deleted", ranges: [] },
      { path: "image.png", status: "added", ranges: [] },
      { path: "new.ts", status: "added", ranges: [{ start: 1, end: 3 }] },
      { path: "shrink.ts", status: "modified", ranges: [] },
    ]);
    // The first commit has no parent.
    expect((await changedFiles(repo.git, first)).map(({ status }) => status)).toEqual(["added", "added", "added"]);
  });

  it("follows a rename and reports both paths", async () => {
    repo.write("src/old.ts", lines(1, 2, 3, 4, 5, 6, 7, 8));
    repo.commit("first");
    repo.run("rm", "--quiet", "src/old.ts");
    repo.write("new.ts", lines(1, 2, 3, 4, 5, 6, 7, "eight"));
    const files = await changedFiles(repo.git, repo.commit("move"));
    expect(files).toEqual([
      { path: "new.ts", previousPath: "src/old.ts", status: "renamed", ranges: [{ start: 8, end: 8 }] },
    ]);
    expect(touchedPaths(files)).toEqual(["src/old.ts", "new.ts"]);
  });

  it("compares a merge with its first parent", async () => {
    repo.commit("first");
    const files = await changedFiles(repo.git, mergeFeature());
    expect(files.map(({ path }) => path)).toEqual(["a.ts", "b.ts"]);
  });

  it("handles unusual paths and the user's diff settings", async () => {
    repo.run("config", "diff.noprefix", "true");
    repo.run("config", "diff.external", "/missing/tool");
    repo.run("config", "color.ui", "always");
    repo.commit("first");
    const paths = ["with space.ts", "caf\u00e9.ts", 'quo"te.ts', "tab\there.ts", "back\\slash.ts"];
    for (const path of paths) repo.write(path, lines(1));
    const files = await changedFiles(repo.git, repo.commit("odd"));
    expect(files.map(({ path }) => path).sort()).toEqual([...paths].sort());
    for (const file of files) expect(file.ranges).toEqual([{ start: 1, end: 1 }]);
  });
});
