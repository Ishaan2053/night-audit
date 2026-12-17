import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openGit } from "../../src/git/command.ts";
import { loadConfig } from "../../src/config/load.ts";
import { LEDGER_FILE, openLedger } from "../../src/ledger/ledger.ts";
import { publishRunLogs } from "../../src/report/publish-run-log.ts";
import { CONFIG, SOURCE_FILE, World } from "../pipeline/world.ts";
import { TempFork } from "../replay/fork.ts";

const PIPELINE = fileURLToPath(new URL("../pipeline/pipeline-process.ts", import.meta.url));
const NIGHT = "2026-12-18";
const NEXT_NIGHT = "2026-12-19";
const HOUR = 3_600_000;
const FINISHED = { code: 0, err: [] };

let fork: TempFork;
let world: World;
beforeEach(() => {
  fork = new TempFork();
  fork.clone.write("nightaudit.yml", CONFIG);
  world = new World(fork.clone.dir, fork.origin);
});
afterEach(() => {
  fork.remove();
});

function logOnMain(night = NIGHT): string {
  return fork.clone.run("--git-dir", fork.origin, "show", `main:reports/runlog-${night}.md`);
}

function logCommits(): string[] {
  return fork.subjects().filter((subject) => subject.startsWith("docs: Night Audit run log"));
}

function warnings(): string[] {
  return world.lines.filter((line) => line.includes("warning: could not commit the run log"));
}

function queued(): number {
  return world.ledger.entries().filter(({ type }) => type === "queued").length;
}

/** Origin refuses the commits of run logs, but not those of reports. */
function refuseRunLogs(): void {
  const script = '#!/bin/sh\nread -r _ new _\nif git log -1 --format=%s "$new" | grep -q "run log"; then echo refused >&2; exit 1; fi\n';
  writeFileSync(join(fork.origin, "hooks", "pre-receive"), script, { mode: 0o755 });
}

describe("the run log on main", () => {
  it("has the last line, and its effect key has the hash of the text", async () => {
    fork.pushToOrigin(SOURCE_FILE, "fine\n");
    expect(await world.run()).toEqual(FINISHED);
    expect(logOnMain()).toMatch(/: run ended$/m);
    expect(fork.subjects().at(-1)).toBe(`docs: Night Audit run log ${NIGHT}`);
    const text = readFileSync(join(fork.clone.dir, `reports/runlog-${NIGHT}.md`), "utf8");
    const hash = createHash("sha256").update(text).digest("hex").slice(0, 12);
    expect(world.ledger.effectStatus(`night-${NIGHT}:reporter:runlog-${hash}`).state).toBe("done");
  });

  it("is not committed again with the same text", async () => {
    fork.pushToOrigin(SOURCE_FILE, "fine\n");
    await world.run();
    const { config } = loadConfig(join(fork.clone.dir, "nightaudit.yml"), {});
    const ledger = openLedger(join(fork.clone.dir, LEDGER_FILE));
    try {
      const log = (line: string): number => world.lines.push(line);
      // A night without a file is skipped.
      await publishRunLogs({ config, git: openGit(fork.clone.dir), ledger, clock: world.clock, log }, [NIGHT, "2026-12-01", NIGHT]);
    } finally {
      ledger.close();
    }
    expect(logCommits()).toHaveLength(1);
    expect(warnings()).toEqual([]);
  });

  it("is committed again when a second run made it longer, and is not audited", async () => {
    fork.pushToOrigin(SOURCE_FILE, "fine\n");
    await world.run();
    expect(await world.run({ hours: "1" })).toEqual(FINISHED);
    expect(logCommits()).toHaveLength(2);
    expect(logOnMain().match(/: run ended$/gm)).toHaveLength(2);
    expect(queued()).toBe(1);
  });

  it("is not committed by a plain run with nothing to do", async () => {
    fork.pushToOrigin(SOURCE_FILE, "fine\n");
    await world.run();
    expect(await world.run()).toEqual(FINISHED);
    expect(logCommits()).toHaveLength(1);
    expect(queued()).toBe(1);
  });

  it("is committed for both nights of a run over noon", async () => {
    await world.clock.sleep(15.5 * HOUR);
    expect(await world.run({ hours: "1" })).toEqual(FINISHED);
    expect(logCommits()).toEqual([NIGHT, NEXT_NIGHT].map((night) => `docs: Night Audit run log ${night}`));
    expect(logOnMain(NEXT_NIGHT)).toContain(": run ended");
  });

  it("is only a warning when the push fails, and the next run tries again", async () => {
    fork.pushToOrigin(SOURCE_FILE, "fine\n");
    refuseRunLogs();
    expect(await world.run()).toEqual(FINISHED);
    expect(warnings()).toEqual([expect.stringContaining(`${NIGHT}: git push`)]);
    expect(logCommits()).toEqual([]);
    writeFileSync(join(fork.origin, "hooks", "pre-receive"), "#!/bin/sh\n", { mode: 0o755 });
    await world.clock.sleep(24 * HOUR);
    expect(await world.run({ hours: "1" })).toEqual(FINISHED);
    expect(logCommits()).toHaveLength(2);
  });

  it("is committed after a failed audit, which keeps its own error", async () => {
    fork.pushToOrigin(SOURCE_FILE, "fine\n");
    world.clock.onSleep = () => {
      throw new Error("disk full");
    };
    const failed = { code: 1, err: ["nightaudit run: disk full"] };
    expect(await world.run({ hours: "1" })).toEqual(failed);
    expect(logOnMain()).toContain("run ended with a problem: `disk full`");
    // The push fails too, and so does the wait before the next try.
    refuseRunLogs();
    expect(await world.run({ hours: "1" })).toEqual(failed);
    expect(warnings()).toHaveLength(1);
  });

  it("is committed by the run of the next night after a kill", async () => {
    fork.pushToOrigin(SOURCE_FILE, "weak\n");
    const child = spawn(process.execPath, [PIPELINE, fork.clone.dir, fork.origin, "fixer: started", "none", "6"], { stdio: "ignore", timeout: 60_000 });
    expect((await once(child, "exit"))[1]).toBe("SIGKILL");
    expect(logCommits()).toEqual([]);
    world = new World(fork.clone.dir, fork.origin);
    world.clock.skip(24 * HOUR);
    expect(await world.run({ hours: "1" })).toEqual(FINISHED);
    expect(logCommits()).toHaveLength(2);
    expect(logOnMain()).toContain(": run started, for 6 h");
    expect(logOnMain()).not.toContain("run ended");
    expect(logOnMain(NEXT_NIGHT)).toContain("**restart**");
  });

  it("does not stop the audit when the heartbeats of the run before cannot be read", async () => {
    fork.clone.write(`.nightaudit/run-${NIGHT}.log/file`, "");
    fork.pushToOrigin(SOURCE_FILE, "fine\n");
    expect(await world.run()).toEqual(FINISHED);
    expect(world.lines[0]).toContain("could not read the heartbeats of the run before");
    expect(logCommits()).toEqual([]);
  });
});
