import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Clock } from "../../src/clock.ts";
import { TempRepo } from "../git/temp-repo.ts";

/** Time that only passes while something sleeps. */
export class FakeClock implements Clock {
  readonly sleeps: number[] = [];
  #time = Date.parse("2026-12-18T20:00:00Z");
  readonly #timers = new Set<{ at: number; ms: number; work: () => void }>();
  /** Runs at the start of every sleep. */
  onSleep: () => void = () => undefined;

  now(): Date {
    return new Date(this.#time);
  }

  sleep(ms: number): Promise<void> {
    this.sleeps.push(ms);
    this.onSleep();
    const end = this.#time + ms;
    for (;;) {
      const next = [...this.#timers].sort((a, b) => a.at - b.at)[0];
      if (next === undefined || next.at > end) break;
      this.#time = next.at;
      next.at += next.ms;
      next.work();
    }
    this.#time = end;
    return Promise.resolve();
  }

  every(ms: number, work: () => void): () => void {
    const timer = { ms, work, at: this.#time + ms };
    this.#timers.add(timer);
    return () => {
      this.#timers.delete(timer);
    };
  }

  /** Time passes without any timer running, as when the computer sleeps. */
  skip(ms: number): void {
    this.#time += ms;
    for (const timer of this.#timers) timer.at += ms;
  }
}

/** An upstream repository and a clone of its fork, whose `origin` is a bare repository. */
export class TempFork {
  readonly upstream = new TempRepo();
  readonly clone = new TempRepo();
  readonly origin = mkdtempSync(join(tmpdir(), "nightaudit-origin-"));
  /** The commit that both start from. */
  readonly base: string;

  constructor() {
    this.upstream.write("a.txt", "one\n");
    this.base = this.upstream.commit("base");
    this.upstream.run("clone", "--quiet", "--bare", ".", this.origin);
    // Origin borrows the clone's objects, so a push has none to move between directories.
    // Sandboxes that refuse such moves would otherwise fail every push.
    writeFileSync(join(this.origin, "objects", "info", "alternates"), `${join(this.clone.dir, ".git", "objects")}\n`);
    this.clone.run("remote", "add", "origin", this.origin);
    this.clone.run("remote", "add", "upstream", this.upstream.dir);
    this.clone.run("pull", "--quiet", "origin", "main");
    // As the README says. Otherwise a pull stops at the HTML page that a run wrote here.
    appendFileSync(join(this.clone.dir, ".git", "info", "exclude"), "reports/\n");
  }

  /** Adds a file to upstream in a commit of its own. */
  addUpstream(name: string, ...args: string[]): string {
    this.upstream.write(name, `${name}\n`);
    return this.upstream.commit(`add ${name}`, ...args);
  }

  /** Someone else pushes a commit to the fork's `main`. */
  pushToOrigin(path: string, contents: string): void {
    this.pushFilesToOrigin({ [path]: contents });
  }

  /** The same with several files in one commit. */
  pushFilesToOrigin(files: Record<string, string>): void {
    const paths = Object.keys(files);
    this.clone.run("pull", "--quiet", "origin", "main");
    for (const [path, contents] of Object.entries(files)) this.clone.write(path, contents);
    this.clone.run("add", "--force", ...paths);
    this.clone.run("commit", "--quiet", "-m", `fork changes ${paths.join(", ")}`);
    this.clone.run("push", "--quiet", "origin", "main");
  }

  /** Subjects on the fork's remote `main`, oldest first. */
  subjects(): string[] {
    return this.clone.run("--git-dir", this.origin, "log", "--reverse", "--format=%s", "main").split("\n");
  }

  remove(): void {
    this.upstream.remove();
    this.clone.remove();
    rmSync(this.origin, { recursive: true, force: true });
  }
}
