import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { findGh, findGit } from "../../src/git/executable.ts";

describe("findGit", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "nightaudit-git-"));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  function addGit(name: string, mode: number): string {
    mkdirSync(join(dir, name));
    writeFileSync(join(dir, name, "git"), "");
    chmodSync(join(dir, name, "git"), mode);
    return join(dir, name);
  }

  it("returns the first executable git", () => {
    const dirs = [join(dir, "missing"), addGit("plain", 0o644), addGit("first", 0o755), addGit("second", 0o755)];
    expect(findGit(dirs)).toBe(join(dir, "first", "git"));
  });

  it("names the directories it searched when there is none", () => {
    expect(() => findGit([dir])).toThrow(`git not found in ${dir}`);
    expect(() => findGh([dir])).toThrow(`gh not found in ${dir}`);
  });
});
