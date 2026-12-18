import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTypeScriptAdapter } from "../../src/adapters/typescript.ts";
import { isLive } from "./live.ts";

const MINUTE_MS = 60_000;

const PRICE = `export function shipping(total) {
  if (total >= 50) return 0;
  return 5;
}
`;

// Misses the boundary: \`total > 50\` survives.
const PRICE_TEST = `import assert from "node:assert";
import { describe, it } from "node:test";
import { shipping } from "../src/price.js";

describe("shipping", () => {
  it("is free for large orders", () => {
    assert.strictEqual(shipping(80), 0);
  });
  it("costs 5 for small orders", () => {
    assert.strictEqual(shipping(10), 5);
  });
  it.skip("is not written yet", () => {});
});
`;

// Installs StrykerJS and its TAP runner from the npm registry.
describe.skipIf(!isLive)("TypeScript adapter on a node --test repository", () => {
  let dir: string;
  let repo: string;
  beforeAll(() => {
    dir = mkdtempSync(join(realpathSync(tmpdir()), "nightaudit-node-test-"));
    repo = join(dir, "repo");
    mkdirSync(join(repo, "src"), { recursive: true });
    mkdirSync(join(repo, "test"));
    const manifest = { private: true, type: "module", scripts: { test: "node --test" } };
    writeFileSync(join(repo, "package.json"), `${JSON.stringify(manifest, null, 2)}\n`);
    writeFileSync(join(repo, "src/price.js"), PRICE);
    writeFileSync(join(repo, "test/price.test.js"), PRICE_TEST);
  });
  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("detects, tests and mutates it", { timeout: 15 * MINUTE_MS }, async () => {
    const manifest = readFileSync(join(repo, "package.json"), "utf8");
    const adapter = createTypeScriptAdapter({ mutationWorkers: 2, toolDir: join(dir, "tools") }).detect(repo);
    if (adapter === undefined) throw new Error("The repository was not detected");
    await adapter.install();

    const run = await adapter.runTests();
    expect(run.passed).toBe(true);
    expect(run.tests).toEqual([
      { file: "test/price.test.js", name: "shipping is free for large orders", status: "passed" },
      { file: "test/price.test.js", name: "shipping costs 5 for small orders", status: "passed" },
      { file: "test/price.test.js", name: "shipping is not written yet", status: "skipped" },
    ]);
    await expect(adapter.baselineFlaky()).resolves.toEqual({ flaky: [], failing: [] });

    const result = await adapter.mutate([{ path: "src/price.js", ranges: [{ start: 1, end: 4 }] }], {
      mutants: 80,
      timeoutMs: 5 * MINUTE_MS,
    });
    expect(result.status).toBe("tested");
    expect(result.mutants.length).toBeGreaterThan(1);
    expect(result.mutants.filter(({ status }) => status === "survived")).toContainEqual(
      expect.objectContaining({ file: "src/price.js", line: 2, replacement: "total > 50" }),
    );
    // Stryker's TAP runner knows only the file that killed a mutant.
    const killers = result.mutants.flatMap(({ killedBy }) => killedBy);
    expect(killers.length).toBeGreaterThan(0);
    for (const test of killers) expect(test).toEqual({ file: "test/price.test.js", name: "" });
    expect(readFileSync(join(repo, "package.json"), "utf8")).toBe(manifest);
  });
});
