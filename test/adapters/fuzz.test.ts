import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ensureFastCheck, FAST_CHECK_VERSION, type NpmInstall } from "../../src/adapters/fuzz.ts";

let home: string;
beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), "nightaudit-fuzz-")));
});
afterEach(() => {
  rmSync(home, { recursive: true, force: true });
});

function writePackage(dir: string, name: string, version: string): void {
  mkdirSync(join(dir, "node_modules", name), { recursive: true });
  writeFileSync(join(dir, "node_modules", name, "package.json"), JSON.stringify({ name, version }));
}

/** A fake npm that records its calls and installs fast-check with one dependency. */
function fakeNpm(fail = false): { install: NpmInstall; calls: { args: readonly string[]; cwd: string }[] } {
  const calls: { args: readonly string[]; cwd: string }[] = [];
  const install: NpmInstall = (args, cwd) => {
    calls.push({ args, cwd });
    writePackage(cwd, "pure-rand", "7.0.0");
    if (fail) return Promise.reject(new Error("npm install failed"));
    writePackage(cwd, "fast-check", FAST_CHECK_VERSION);
    return Promise.resolve();
  };
  return { install, calls };
}

function versionAt(name: string): unknown {
  return (JSON.parse(readFileSync(join(home, "node_modules", name, "package.json"), "utf8")) as { version: unknown }).version;
}

describe("ensureFastCheck", () => {
  it("installs once for two calls, outside the staging directory", async () => {
    const npm = fakeNpm();
    await ensureFastCheck(home, npm.install);
    await ensureFastCheck(home, npm.install);
    expect(npm.calls).toHaveLength(1);
    expect(npm.calls[0]?.args).toEqual([
      "install",
      "--save-exact",
      "--ignore-scripts",
      "--no-audit",
      "--no-fund",
      "--registry=https://registry.npmjs.org/",
      `fast-check@${FAST_CHECK_VERSION}`,
    ]);
    expect(npm.calls[0]?.cwd.startsWith(join(home, "installing-fast-check-"))).toBe(true);
    expect(versionAt("fast-check")).toBe(FAST_CHECK_VERSION);
    expect(versionAt("pure-rand")).toBe("7.0.0");
    expect(readdirSync(home).sort()).toEqual(["node_modules"]);
  });

  it("replaces another version", async () => {
    writePackage(home, "fast-check", "5.0.0");
    const npm = fakeNpm();
    await ensureFastCheck(home, npm.install);
    expect(npm.calls).toHaveLength(1);
    expect(versionAt("fast-check")).toBe(FAST_CHECK_VERSION);
  });

  it("leaves nothing behind after a failure", async () => {
    const npm = fakeNpm(true);
    await expect(ensureFastCheck(home, npm.install)).rejects.toThrow("npm install failed");
    expect(readdirSync(home)).toEqual([]);
  });

  it("fails when npm did not install fast-check", async () => {
    await expect(ensureFastCheck(home, () => Promise.resolve())).rejects.toThrow("did not install fast-check");
    expect(existsSync(join(home, "node_modules"))).toBe(false);
    expect(readdirSync(home)).toEqual([]);
  });
});
