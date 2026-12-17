import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cronServicePid, userCrontab } from "../../src/schedule/cron.ts";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "nightaudit-cron-"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

/** A crontab program that is this shell script. */
function program(script: string) {
  const file = join(dir, "crontab");
  writeFileSync(file, `#!/bin/sh\n${script}\n`, { mode: 0o755 });
  return userCrontab(file);
}

describe("userCrontab", () => {
  it("reads with -l and writes to standard input", async () => {
    const crontab = program(`case "$1" in -l) echo "1 1 * * * job";; -) cat > '${join(dir, "written")}';; esac`);
    expect(await crontab.read()).toBe("1 1 * * * job\n");
    await crontab.write("2 2 * * * 100\\% # x\n");
    expect(readFileSync(join(dir, "written"), "utf8")).toBe("2 2 * * * 100\\% # x\n");
  });

  it.each(["no crontab for me", "crontab: no crontab for me"])("reads '%s' as empty", async (message) => {
    expect(await program(`echo "${message}" >&2; exit 1`).read()).toBe("");
  });

  it("does not take any other failure for an empty crontab", async () => {
    await expect(program("echo 'fopen: Permission denied' >&2; exit 1").read()).rejects.toThrow("Permission denied");
  });

  it("reports a refused crontab", async () => {
    await expect(program("echo 'bad minute' >&2; exit 1").write("x\n")).rejects.toThrow("bad minute");
  });
});

describe("cronServicePid", () => {
  it("returns the first process that is alive", () => {
    const files = ["missing", "text", "dead", "alive"].map((name) => join(dir, name));
    writeFileSync(join(dir, "text"), "none");
    writeFileSync(join(dir, "dead"), "41\n");
    writeFileSync(join(dir, "alive"), "42\n");
    expect(cronServicePid((pid) => pid === 42, files)).toBe(42);
    expect(cronServicePid(() => false, files)).toBeUndefined();
  });
});
