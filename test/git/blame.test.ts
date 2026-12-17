import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { linesFrom } from "../../src/git/blame.ts";
import { TempRepo } from "./temp-repo.ts";

let repo: TempRepo;
beforeEach(() => {
  repo = new TempRepo();
  repo.write("a.ts", "one\ntwo\n");
  repo.commit("first");
});
afterEach(() => {
  repo.remove();
});

describe("linesFrom", () => {
  it("follows lines that later commits moved and leaves out those they replaced", async () => {
    repo.write("a.ts", "one\nA\nB\nC\ntwo\nD\n");
    const sha = repo.commit("change");
    expect(await linesFrom(repo.git, sha, "a.ts", sha)).toEqual([{ start: 2, end: 4 }, { start: 6, end: 6 }]);
    repo.write("a.ts", "zero\none\nA\nother\nC\ntwo\nD\n");
    const later = repo.commit("later");
    expect(await linesFrom(repo.git, sha, "a.ts", later)).toEqual([
      { start: 3, end: 3 },
      { start: 5, end: 5 },
      { start: 7, end: 7 },
    ]);
  });

  it("gives the lines of a merged branch to the merge", async () => {
    repo.run("checkout", "--quiet", "-b", "feature");
    repo.write("a.ts", "one\ntwo\nthree\n");
    const inner = repo.commit("feature work");
    repo.run("checkout", "--quiet", "main");
    repo.run("merge", "--quiet", "--no-ff", "-m", "merge", "feature");
    const merge = repo.run("rev-parse", "HEAD");
    expect(await linesFrom(repo.git, merge, "a.ts", merge)).toEqual([{ start: 3, end: 3 }]);
    expect(await linesFrom(repo.git, inner, "a.ts", merge)).toEqual([]);
  });

  it("returns undefined for a file that is gone", async () => {
    const sha = repo.run("rev-parse", "HEAD");
    repo.run("rm", "--quiet", "a.ts");
    expect(await linesFrom(repo.git, sha, "a.ts", repo.commit("remove"))).toBeUndefined();
  });
});
