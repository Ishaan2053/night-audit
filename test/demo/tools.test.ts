import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { STRYKER_VERSION, TYPESCRIPT_VERSION } from "../../src/adapters/stryker.ts";
import { ensureDemoTools, VITEST_VERSION, type DemoInstaller } from "../../src/demo/tools.ts";

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(realpathSync(tmpdir()), "nightaudit-demo-tools-"));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const fakeInstall = vi.fn<DemoInstaller>((_name, _args, cwd) => {
  mkdirSync(join(cwd, "node_modules"));
  writeFileSync(join(cwd, "node_modules", "marker"), "");
  return Promise.resolve();
});

describe("ensureDemoTools", () => {
  beforeEach(() => {
    fakeInstall.mockClear();
  });

  it("installs once and returns the same node_modules the second time", async () => {
    const cache = join(dir, "cache");
    const first = await ensureDemoTools(cache, fakeInstall);
    const second = await ensureDemoTools(cache, fakeInstall);
    expect(second).toBe(first);
    expect(isAbsolute(first)).toBe(true);
    expect(first).toBe(join(cache, `demo-${STRYKER_VERSION}-${VITEST_VERSION}`, "node_modules"));
    expect(existsSync(join(first, "marker"))).toBe(true);
    expect(fakeInstall).toHaveBeenCalledTimes(1);
    expect(readdirSync(cache)).toEqual([`demo-${STRYKER_VERSION}-${VITEST_VERSION}`]);
  });

  it("installs the pinned tools with npm from the public registry, without secrets", async () => {
    vi.stubEnv("GITHUB_TOKEN", "secret");
    try {
      await ensureDemoTools(dir, fakeInstall);
    } finally {
      vi.unstubAllEnvs();
    }
    const [name, args, , env] = fakeInstall.mock.calls[0] ?? [];
    expect(name).toBe("npm");
    expect(args).toEqual([
      "install",
      "--save-exact",
      "--ignore-scripts",
      "--no-audit",
      "--no-fund",
      "--registry=https://registry.npmjs.org/",
      `@stryker-mutator/core@${STRYKER_VERSION}`,
      `@stryker-mutator/vitest-runner@${STRYKER_VERSION}`,
      `vitest@${VITEST_VERSION}`,
      `typescript@${TYPESCRIPT_VERSION}`,
    ]);
    expect(env).toHaveProperty("GITHUB_TOKEN", undefined);
  });

  it("leaves no directory after a failed install", async () => {
    const cache = join(dir, "cache");
    const failing = vi.fn<DemoInstaller>(() => Promise.reject(new Error("offline")));
    await expect(ensureDemoTools(cache, failing)).rejects.toThrow("offline");
    expect(readdirSync(cache)).toEqual([]);
  });
});
