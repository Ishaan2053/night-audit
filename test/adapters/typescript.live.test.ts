import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTypeScriptAdapter } from "../../src/adapters/typescript.ts";

const FIXTURE = join(import.meta.dirname, "../fixtures/ts-sample");

// Installs packages from the npm registry.
describe.skipIf(process.env["NIGHTAUDIT_LIVE"] !== "1")("TypeScript adapter on the fixture", () => {
  let dir: string;
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "nightaudit-live-"));
    cpSync(FIXTURE, join(dir, "repo"), { recursive: true });
  });
  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("finds the mutant that the weak test misses", { timeout: 600_000 }, async () => {
    const repo = join(dir, "repo");
    const manifest = readFileSync(join(repo, "package.json"), "utf8");
    const adapter = createTypeScriptAdapter({ mutationWorkers: 2, toolDir: join(dir, "tools") }).detect(repo);
    if (adapter === undefined) throw new Error("The fixture was not detected");
    await adapter.install();
    await expect(adapter.baselineFlaky()).resolves.toEqual({ flaky: [], failing: [] });

    const files = [{ path: "src/price.ts", ranges: [{ start: 1, end: 9 }] }];
    const all = await adapter.mutate(files, { mutants: 80, timeoutMs: 120_000 });
    expect(all.skipped).toEqual([]);
    expect(all.mutants.filter(({ status }) => status !== "killed")).toEqual([
      {
        file: "src/price.ts",
        line: 8,
        mutator: "EqualityOperator",
        status: "survived",
        replacement: "total > 50",
        killedBy: [],
      },
    ]);

    const capped = await adapter.mutate(files, { mutants: 4, timeoutMs: 120_000 });
    expect(capped.mutants).toHaveLength(4);
    expect(capped.skipped).toEqual([{ file: "src/price.ts", start: 8, end: 9, reason: "budget" }]);

    // Stryker reads paths as globs.
    mkdirSync(join(repo, "src/[id]"));
    writeFileSync(join(repo, "src/[id]/a,b.ts"), "export const twice = (n: number): number => n * 2;\n");
    const untested = await adapter.mutate([{ path: "src/[id]/a,b.ts", ranges: [{ start: 1, end: 1 }] }], {
      mutants: 80,
      timeoutMs: 120_000,
    });
    expect(untested.mutants.map(({ file, status }) => [file, status])).toEqual([
      ["src/[id]/a,b.ts", "survived"],
      ["src/[id]/a,b.ts", "survived"],
    ]);

    // No test imports this file, so Stryker needs a second run with all tests.
    writeFileSync(join(repo, "src/untested.ts"), "export const half = (n: number): number => n / 2;\n");
    const alone = { path: "src/untested.ts", ranges: [{ start: 1, end: 1 }] };
    const second = await adapter.mutate([alone], { mutants: 80, timeoutMs: 120_000 });
    expect(second.skipped).toEqual([]);
    expect(second.mutants.map(({ file, status }) => [file, status])).toEqual([
      ["src/untested.ts", "survived"],
      ["src/untested.ts", "survived"],
    ]);

    // Next to a tested file, one run with the related tests reports its mutants too.
    const mixed = await adapter.mutate([...files, alone], { mutants: 80, timeoutMs: 120_000 });
    const untestedStatuses = mixed.mutants.filter(({ file }) => file === alone.path).map(({ status }) => status);
    expect(untestedStatuses).toEqual(["no-coverage", "no-coverage"]);
    expect(mixed.mutants).toHaveLength(all.mutants.length + 2);
    expect(readFileSync(join(repo, "package.json"), "utf8")).toBe(manifest);
  });
});
