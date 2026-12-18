import { lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createDemoRepo } from "../../src/demo/sample.ts";
import { DEMO_NOTICE, DEMO_URL, demoOverrides } from "../../src/demo/services.ts";

let dir: string;
let clone: string;
let modules: string;

beforeEach(async () => {
  dir = mkdtempSync(join(realpathSync(tmpdir()), "nightaudit-demo-services-"));
  ({ clone } = await createDemoRepo(dir));
  modules = join(dir, "tools", "node_modules");
  mkdirSync(modules, { recursive: true });
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

function prompt(text: string): string {
  const file = join(dir, "prompt.md");
  writeFileSync(file, text);
  return file;
}

function tirion() {
  const { tirion } = demoOverrides(dir, modules).services ?? {};
  if (tirion === undefined) throw new Error("no tirion");
  return tirion;
}

describe("demoOverrides", () => {
  it("says it is a demo and links to example.com, never to GitHub", async () => {
    const overrides = demoOverrides(dir, modules);
    expect(overrides.notice).toBe(DEMO_NOTICE);
    expect(overrides.repoUrl).toBe(DEMO_URL);
    const gh = overrides.gh;
    if (gh === undefined) throw new Error("no gh");
    const created = await gh(["pr", "create", "--head", "main"]);
    expect(created.trim()).toBe("https://example.com/demo/pull/1");
    const listed = JSON.parse(await gh(["pr", "list", "--head", "main"])) as { url: string }[];
    expect(listed.map(({ url }) => url)).toEqual(["https://example.com/demo/pull/1"]);
  });

  it("has a clean SonarQube and no agents", async () => {
    const { services = {} } = demoOverrides(dir, modules);
    expect(services.agents).toBeUndefined();
    expect(services.reviewer).toBeUndefined();
    const target = { pullRequest: 1 };
    expect(await services.sonar?.waitForAnalysis(target, "abc", 1000)).toMatchObject({ commit: "abc" });
    expect(await services.sonar?.newIssues(target)).toEqual([]);
    expect((await services.sonar?.qualityGate(target))?.status).toBe("passed");
  });

  it("appends a passing test for the shipping commit", async () => {
    const before = readFileSync(join(clone, "test/shipping.test.ts"), "utf8");
    const run = await tirion()({ cwd: clone, promptFile: prompt("Fix src/shipping.ts"), timeoutSec: 60 });
    expect(run).toEqual({ status: "done", sessionId: "demo", finalText: "", attempts: 1, vortexReady: false });
    const after = readFileSync(join(clone, "test/shipping.test.ts"), "utf8");
    expect(after.startsWith(before)).toBe(true);
    expect(after.slice(before.length)).toContain("expect(shipsFree(50)).toBe(true)");
    expect(readFileSync(join(clone, "test/pages.test.ts"), "utf8")).not.toContain("pageCount(20, 10)");
  });

  it("appends a failing test for the pages commit", async () => {
    const before = readFileSync(join(clone, "test/pages.test.ts"), "utf8");
    await tirion()({ cwd: clone, promptFile: prompt("Fix src/pages.ts"), timeoutSec: 60 });
    const after = readFileSync(join(clone, "test/pages.test.ts"), "utf8");
    expect(after.startsWith(before)).toBe(true);
    expect(after.slice(before.length)).toContain("expect(pageCount(20, 10)).toBe(2)");
  });

  it("has no answer for another prompt", async () => {
    await expect(tirion()({ cwd: clone, promptFile: prompt("Fix src/price.ts"), timeoutSec: 60 })).rejects.toThrow(
      "no answer",
    );
  });

  it("uses the real TypeScript adapter, whose install links the tools once", async () => {
    const adapter = demoOverrides(dir, modules).services?.adapters?.detect(clone);
    if (adapter === undefined) throw new Error("the sample was not detected");
    expect(adapter.isTestPath("test/pages.test.ts")).toBe(true);
    await adapter.install();
    await adapter.install();
    const link = join(clone, "node_modules");
    expect(lstatSync(link).isSymbolicLink()).toBe(true);
    expect(readlinkSync(link)).toBe(modules);
  });
});
