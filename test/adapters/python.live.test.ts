import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPythonAdapter } from "../../src/adapters/python.ts";

const FIXTURE = join(import.meta.dirname, "../fixtures/py-sample");

// Installs packages from PyPI.
describe.skipIf(process.env["NIGHTAUDIT_LIVE"] !== "1")("Python adapter on the fixture", () => {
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
    const manifest = readFileSync(join(repo, "pyproject.toml"), "utf8");
    const adapter = createPythonAdapter({ mutationWorkers: 2 }).detect(repo);
    if (adapter === undefined) throw new Error("The fixture was not detected");
    await adapter.install();
    await expect(adapter.runTests()).resolves.toEqual({
      passed: true,
      tests: [
        { file: "tests/test_price.py", name: "test_applies_the_discount", status: "passed" },
        { file: "tests/test_price.py", name: "test_ships_large_orders_for_free", status: "passed" },
      ],
    });

    const path = "src/py_sample/__init__.py";
    const files = [{ path, ranges: [{ start: 1, end: 8 }] }];
    const budget = { mutants: 80, timeoutMs: 120_000 };
    const all = await adapter.mutate(files, budget);
    expect(all).toMatchObject({ status: "tested", skipped: [] });
    const survivor = { file: path, line: 8, status: "survived", killedBy: [] };
    expect(all.mutants.filter(({ status }) => status !== "killed")).toEqual([
      { ...survivor, mutator: "py_sample.x_ships_free__mutmut_1", replacement: "return total > 50" },
      { ...survivor, mutator: "py_sample.x_ships_free__mutmut_2", replacement: "return total >= 51" },
    ]);
    expect(all.mutants.length).toBeGreaterThan(2);

    const capped = await adapter.mutate(files, { ...budget, mutants: all.mutants.length - 1 });
    expect(capped.skipped).toEqual([{ file: path, start: 8, end: 8, reason: "budget" }]);

    // Code without any test.
    writeFileSync(join(repo, "src/py_sample/extra.py"), "def twice(n):\n    return n * 2\n");
    const extra = [{ path: "src/py_sample/extra.py", ranges: [{ start: 1, end: 2 }] }];
    const untested = await adapter.mutate(extra, budget);
    expect(untested.status).toBe("tested");
    expect([...new Set(untested.mutants.map(({ status }) => status))]).toEqual(["no-coverage"]);

    // A test that passes only once per process, which needs the fork server.
    const test = join(repo, "tests/test_extra.py");
    const header = "from py_sample.extra import twice\n\nN = [2]\n\n\n";
    writeFileSync(test, `${header}def test_twice():\n    assert twice(N[0]) == 4\n    N[0] = 0\n`);
    const isolated = await adapter.mutate(extra, budget);
    expect(isolated.status).toBe("tested");
    expect(isolated.mutants.map(({ status }) => status)).toContain("killed");

    writeFileSync(test, `${header}def test_twice():\n    assert twice(2) == 5\n`);
    const broken = await adapter.mutate(extra, budget);
    const reason: unknown = expect.stringContaining("test_twice");
    expect(broken).toMatchObject({ status: "unsupported", mutants: [], reason });
    expect(readFileSync(join(repo, "pyproject.toml"), "utf8")).toBe(manifest);
  });
});
