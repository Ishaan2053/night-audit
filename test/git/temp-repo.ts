import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { openGit, type Git } from "../../src/git/command.ts";
import { findGit } from "../../src/git/executable.ts";

/** A git repository in a temporary directory, on branch `main`, without any commits. */
export class TempRepo {
  readonly dir = mkdtempSync(join(tmpdir(), "nightaudit-repo-"));
  readonly git: Git = openGit(this.dir);

  constructor() {
    this.run("init", "--quiet", "--initial-branch=main");
    this.run("config", "user.name", "Jane");
    this.run("config", "user.email", "jane@example.com");
    this.run("config", "commit.gpgsign", "false");
  }

  run(...args: string[]): string {
    return execFileSync(findGit(), args, { cwd: this.dir, encoding: "utf8", timeout: 10_000 }).trim();
  }

  write(path: string, contents: string | Buffer): void {
    mkdirSync(dirname(join(this.dir, path)), { recursive: true });
    writeFileSync(join(this.dir, path), contents);
  }

  /** Commits everything in the working tree and returns the SHA. */
  commit(message: string, ...args: string[]): string {
    this.run("add", "--all");
    this.run("commit", "--quiet", "--allow-empty", "-m", message, ...args);
    return this.run("rev-parse", "HEAD");
  }

  remove(): void {
    rmSync(this.dir, { recursive: true, force: true });
  }
}
