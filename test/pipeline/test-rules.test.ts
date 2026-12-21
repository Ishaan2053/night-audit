import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FixCheckout } from "../../src/pipeline/fix-checkout.ts";
import {
  describeTestProblems,
  REFUSED_PYTHON_CODE,
  REFUSED_SCRIPT_CODE,
  type TestProblem,
} from "../../src/pipeline/test-rules.ts";
import { TempRepo } from "../git/temp-repo.ts";
import { FakeAdapter } from "./world.ts";

let repo: TempRepo;
beforeEach(() => {
  repo = new TempRepo();
});
afterEach(() => {
  repo.remove();
});

function writeAll(files: Record<string, string | Buffer>): void {
  for (const [path, contents] of Object.entries(files)) repo.write(path, contents);
}

/** A problem as one string: refused code in brackets before the line. */
function show({ where, construct }: TestProblem): string {
  return construct === undefined ? where : `[${construct}] ${where}`;
}

/** Commits `before`, lets `change` work on it and returns what `changedTests` says. */
async function problemsAfter(before: Record<string, string | Buffer>, change: () => void): Promise<string[]> {
  writeAll(before);
  const base = repo.commit("base");
  const checkout = await FixCheckout.prepare(repo.git, new FakeAdapter(repo.dir), base);
  change();
  return (await checkout.changedTests(repo.commit("change"))).map(show);
}

function edit(path: string, before: string, after: string): Promise<string[]> {
  return problemsAfter({ [path]: before }, () => {
    repo.write(path, after);
  });
}

const TS = `import { a } from "../src/a.ts";

it.each([
  [1, 2],
  [3, 4]
])("adds", (x, y) => {
  expect(a(x)).toBe(y);
});
`;

const PY = `from pkg import a


@pytest.mark.parametrize("x", [
    1,
    2
])
def test_a(x):
    assert a(x) == 1


class TestB:
    def test_b(self):
        assert a(2) == 1
`;

/** Replaces text that must be there. */
function swap(text: string, old: string, replacement: string): string {
  if (!text.includes(old)) throw new Error(`not in the text: ${old}`);
  return text.replace(old, () => replacement);
}

describe("changes to existing TypeScript tests", () => {
  it.each([
    ["a new test at the end", `${TS}\nit("is new", () => {\n  expect(a(0)).toBe(1);\n});\n`],
    ["a new last case, which adds a comma", swap(TS, "  [3, 4]\n", "  [3, 4],\n  [5, 6],\n")],
    ["trailing spaces", swap(TS, "toBe(y);", "toBe(y);  ")],
    ["one more imported name", swap(TS, "{ a }", "{ a, b }")],
    ["an import split over lines", swap(TS, "{ a }", "{\n  a,\n  b, // new\n}")],
    ["a default import next to the names", swap(TS, "{ a }", "all, { a }")],
    ["a closed comment", `${TS}/**\n * More.\n */\nit("b", () => {});\n`],
    ["comment signs in strings", `${TS}it("b", () => { expect(glob("src/**", 'a/*', \`b/*\`)).toBe(1); }); // not /* here\n`],
    ["words that only look forbidden", `${TS}it("b", () => { exit(); vi.mocked(a); return a(1); });\n// the value to return\n`],
  ])("allows %s", async (_name, after) => {
    expect(await edit("test/a.test.ts", TS, after)).toEqual([]);
  });

  it.each([
    ["a loosened assertion", swap(TS, "toBe(y)", "toBeDefined()"), "expect(a(x)).toBe(y);"],
    ["an assertion in a comment", swap(TS, "  expect", "  // expect"), "expect(a(x)).toBe(y);"],
    ["a removed case", swap(TS, "  [1, 2],\n", ""), "[1, 2],"],
    ["another indentation", swap(TS, "  expect", "    expect"), "expect(a(x)).toBe(y);"],
    ["another order", swap(TS, "  [1, 2],\n  [3, 4]\n", "  [3, 4],\n  [1, 2]\n"), "[3, 4]"],
    ["an import without an old name", swap(TS, "{ a }", "{ b }"), 'import { a } from "../src/a.ts";'],
    ["an import from elsewhere", swap(TS, "../src/a.ts", "./fake.ts"), 'import { a } from "../src/a.ts";'],
    ["a removed empty line", swap(TS, "\n\n", "\n"), "(empty line)"],
    ["a comment around an old line", swap(TS, "  expect(a(x)).toBe(y);\n", "  /*\n  expect(a(x)).toBe(y); \n  */\n"), "/*"],
    ["a comment that is closed further on", swap(TS, "  expect(a(x)).toBe(y);\n", "  /*\n  expect(a(x)).toBe(y);\n  */\n"), "/*"],
  ])("refuses %s", async (_name, after, line) => {
    expect(await edit("test/a.test.ts", TS, after)).toEqual([`test/a.test.ts: ${line}`]);
  });

  const SKIPS = ".skip, .skipIf, .runIf, .todo, .only, .fails or .failing";

  it.each([
    ['it.skip("b", () => {});', SKIPS],
    ['it.skipIf(slow)("b", () => {});', SKIPS],
    ['it.runIf(slow)("b", () => {});', SKIPS],
    ['it.todo("b");', SKIPS],
    ['describe.only("b", () => {});', SKIPS],
    ['it.fails("b", () => {});', SKIPS],
    ['it.failing("b", () => {});', SKIPS],
    ['xit("b", () => {});', "xit, xtest or xdescribe"],
    ['xtest("b", () => {});', "xit, xtest or xdescribe"],
    ['xdescribe("b", () => {});', "xit, xtest or xdescribe"],
    ["return;", "an early return"],
    ["if (slow) return", "an early return"],
    ["if (false) {", "if (false) or if (0)"],
    ["if (0) {", "if (false) or if (0)"],
    ['vi.mock("../src/a.ts");', "vi.mock or jest.mock"],
    ['jest.mock("../src/a.ts");', "vi.mock or jest.mock"],
    ['vi.doMock("../src/a.ts");', "vi.doMock or jest.doMock"],
    ['vi.stubGlobal("fetch", a);', "vi.stubGlobal"],
  ])("refuses the new line %s", async (line, construct) => {
    expect(await edit("test/a.test.ts", TS, `${TS}${line}\n`)).toEqual([`[${construct}] test/a.test.ts: ${line}`]);
  });

  it("tells a refused new line from a changed old one", async () => {
    const after = `${swap(TS, "toBe(y)", "toBeDefined()")}vi.stubGlobal("process", undefined);\n`;
    expect(await edit("test/a.test.ts", TS, after)).toEqual([
      "test/a.test.ts: expect(a(x)).toBe(y);",
      '[vi.stubGlobal] test/a.test.ts: vi.stubGlobal("process", undefined);',
    ]);
  });

  it("allows a forbidden word that was there before", async () => {
    const before = `${TS}it.skip("old", () => {})`;
    expect(await edit("test/a.test.ts", before, `${before}\nit("b", () => {});\n`)).toEqual([]);
  });

  it("knows a type import", async () => {
    const before = 'import type { A } from "a";\n';
    const path = "test/a.test.ts";
    expect(await edit(path, before, 'import { type A, b } from "a";\n')).toEqual([]);
    expect(await edit(path, before, 'import { A, b } from "a";\n')).toEqual([]);
    expect(await edit(path, before, 'import type { B } from "a";\n')).toHaveLength(1);
  });
});

describe("changes to existing Python tests", () => {
  it.each([
    ["a new test at the end", `${PY}\n\ndef test_c():\n    assert a(3) == 1\n`],
    ["a new last case", swap(PY, "    2\n", "    2,\n    3,\n")],
    ["one more imported name", swap(PY, "import a", "import a, b")],
    ["an import in brackets", swap(PY, "import a", "import (\n    a,  # old\n    b,\n)")],
    ["an import that continues", swap(PY, "import a", "import a, \\\n    b")],
    ["an old name at another indentation", `${PY}\n    def test_a(self):\n        assert a(3) == 1\n`],
    ["a return with a value", `${PY}\n\ndef helper():\n    return 1\n`],
  ])("allows %s", async (_name, after) => {
    expect(await edit("test/test_a.py", PY, after)).toEqual([]);
  });

  it.each([
    ["a loosened assertion", swap(PY, "a(x) == 1", "a(x)"), "assert a(x) == 1"],
    ["a removed case", swap(PY, "    1,\n", ""), "1,"],
    ["an import without an old name", swap(PY, "import a", "import b"), "from pkg import a"],
    ["a second test with an old name", `${PY}\n\ndef test_a():\n    pass\n`, "def test_a():"],
    ["a second method with an old name", `${PY}\n    async def test_b(self):\n        pass\n`, "async def test_b(self):"],
  ])("refuses %s", async (_name, after, line) => {
    expect(await edit("test/test_a.py", PY, after)).toEqual([`test/test_a.py: ${line}`]);
  });

  const PYTEST = "pytest.skip, pytest.xfail or pytest.importorskip";
  const MARK = "pytest.mark.skip, pytest.mark.skipif or pytest.mark.xfail";

  it.each([
    ['pytest.skip("slow")', PYTEST],
    ["pytest.xfail()", PYTEST],
    ['np = pytest.importorskip("numpy")', PYTEST],
    ["@pytest.mark.skip", MARK],
    ["@pytest.mark.skipif(slow)", MARK],
    ["@pytest.mark.xfail", MARK],
    ["pytestmark = []", "pytestmark"],
    ["__test__ = 0", "__test__"],
    ["return", "an early return"],
    ["if slow: return  # later", "an early return"],
    ["if False:", "if False"],
  ])("refuses the new line %s", async (line, construct) => {
    expect(await edit("test/test_a.py", PY, `${PY}        ${line}\n`)).toEqual([`[${construct}] test/test_a.py: ${line}`]);
  });
});

describe("changes to whole files", () => {
  const OLD = { "test/a.test.ts": TS };

  it.each([
    ["deleted", () => { repo.run("rm", "--quiet", "test/a.test.ts"); }, "test/a.test.ts: deleted"],
    ["renamed", () => { repo.run("mv", "test/a.test.ts", "test/b.test.ts"); }, "test/a.test.ts: renamed to test/b.test.ts"],
    ["made binary", () => { repo.write("test/a.test.ts", `${TS}\0`); }, "test/a.test.ts: binary"],
  ])("refuses a test file that is %s", async (_name, change, problem) => {
    expect(await problemsAfter(OLD, change)).toEqual([problem]);
  });

  it.each(["test/conftest.py", "test/vitest.setup.ts", "test/jest-setup.js", "test/setupTests.ts", "test/__mocks__/a.ts"])(
    "refuses the new file %s",
    async (path) => {
      expect(await problemsAfter(OLD, () => { repo.write(path, "x\n"); })).toEqual([`${path}: new setup for other tests`]);
    },
  );

  it("leaves new test files and files that are not tests alone", async () => {
    const problems = await problemsAfter({ ...OLD, "src/a.ts": "old\n" }, () => {
      writeAll({ "test/setup.test.ts": 'vi.mock("a");\nit.skip("b");\n', "src/a.ts": "new\n" });
    });
    expect(problems).toEqual([]);
  });

  it("lets snapshots and data only grow", async () => {
    expect(await edit("test/data.json", '[\n  "a"\n]\n', '[\n  "a",\n  "it.skip"\n]\n')).toEqual([]);
    expect(await edit("test/data.json", '[\n  "a"\n]\n', '[\n  "b"\n]\n')).toEqual(['test/data.json: "a"']);
  });

  it("cuts long lines", async () => {
    expect(await edit("test/a.test.ts", `${"x".repeat(200)}\n`, "y\n")).toEqual([`test/a.test.ts: ${"x".repeat(120)}`]);
  });
});

describe("describeTestProblems", () => {
  const changed = (where: string): TestProblem => ({ where });
  const stub = { where: "test/path.test.ts: vi.stubGlobal(\"process\", undefined);", construct: "vi.stubGlobal" };

  it("lists the first five", () => {
    expect(describeTestProblems([changed("a: 1")])).toBe("Tirion changed existing tests: a: 1");
    expect(describeTestProblems(["1", "2", "3", "4", "5", "6", "7"].map(changed))).toBe(
      "Tirion changed existing tests: 1, 2, 3, 4, 5 and 2 more",
    );
  });

  it("names refused code in new lines", () => {
    expect(describeTestProblems([stub])).toBe(
      'Tirion used vi.stubGlobal, which new tests may not use: test/path.test.ts: vi.stubGlobal("process", undefined);',
    );
  });

  it("lists changed tests and refused code together, five lines in all", () => {
    const skip = { where: "b: it.skip", construct: "it.skip" };
    expect(describeTestProblems([stub, changed("a: 1"), skip])).toBe(
      "Tirion changed existing tests: a: 1; " +
        `Tirion used vi.stubGlobal, which new tests may not use: ${stub.where}; ` +
        "Tirion used it.skip, which new tests may not use: b: it.skip",
    );
    const many = [stub, ...["1", "2", "3", "4", "5"].map(changed)];
    expect(describeTestProblems(many)).toBe("Tirion changed existing tests: 1, 2, 3, 4, 5 and 1 more");
  });
});

describe("refused code", () => {
  it.each([REFUSED_SCRIPT_CODE, REFUSED_PYTHON_CODE])("describes every pattern", ({ patterns, descriptions }) => {
    expect(descriptions).toHaveLength(patterns.length);
  });
});
