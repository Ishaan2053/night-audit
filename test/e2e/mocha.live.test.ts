import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTypeScriptAdapter } from "../../src/adapters/typescript.ts";
import { isLive } from "./live.ts";

const MINUTE_MS = 60_000;

const PRICE = `function shipping(total) {
  if (total >= 50) return 0;
  return 5;
}

module.exports = { shipping };
`;

// Misses the boundary: \`total > 50\` survives.
const PRICE_SPEC = `const assert = require("node:assert");
const { shipping } = require("../src/price.js");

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

// Installs Mocha 11 and StrykerJS from the npm registry.
describe.skipIf(!isLive)("TypeScript adapter on a Mocha 11 repository", () => {
  let dir: string;
  let repo: string;
  beforeAll(() => {
    dir = mkdtempSync(join(realpathSync(tmpdir()), "nightaudit-mocha-"));
    repo = join(dir, "repo");
    mkdirSync(join(repo, "src"), { recursive: true });
    mkdirSync(join(repo, "test"));
    const manifest = { private: true, scripts: { test: "mocha" }, devDependencies: { mocha: "11.8.0" } };
    writeFileSync(join(repo, "package.json"), `${JSON.stringify(manifest, null, 2)}\n`);
    writeFileSync(join(repo, ".mocharc.json"), '{ "spec": "test/**/*.spec.js" }\n');
    writeFileSync(join(repo, "src/price.js"), PRICE);
    writeFileSync(join(repo, "test/price.spec.js"), PRICE_SPEC);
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
      { file: "test/price.spec.js", name: "shipping is free for large orders", status: "passed" },
      { file: "test/price.spec.js", name: "shipping costs 5 for small orders", status: "passed" },
      { file: "test/price.spec.js", name: "shipping is not written yet", status: "skipped" },
    ]);
    await expect(adapter.baselineFlaky()).resolves.toEqual({ flaky: [], failing: [] });

    const result = await adapter.mutate([{ path: "src/price.js", ranges: [{ start: 1, end: 4 }] }], {
      mutants: 80,
      timeoutMs: 5 * MINUTE_MS,
    });
    expect(result.skipped).toEqual([]);
    expect(result.mutants.length).toBeGreaterThan(1);
    expect(result.mutants.filter(({ status }) => status === "survived")).toContainEqual(
      expect.objectContaining({ file: "src/price.js", line: 2, replacement: "total > 50" }),
    );
    expect(readFileSync(join(repo, "package.json"), "utf8")).toBe(manifest);
  });
});
