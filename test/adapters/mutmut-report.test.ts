import { describe, expect, it } from "vitest";
import { mutantPatterns, mutmutConfig } from "../../src/adapters/mutmut.ts";
import { parseListedMutants, parseMeta, type ListedMutant } from "../../src/adapters/mutmut-report.ts";

function mutant(fn: string, number: number): ListedMutant {
  const name = `${fn}__mutmut_${String(number)}`;
  return { file: "src/a.py", function: fn, name, start: number, end: number, replacement: "return 1" };
}

describe("parseMeta", () => {
  it.each([
    [0, "survived"],
    [1, "killed"],
    [3, "killed"],
    [5, "no-coverage"],
    [33, "no-coverage"],
    [36, "timeout"],
    [-24, "timeout"],
    [-11, "error"],
    [35, "error"],
    [null, "error"],
    [undefined, "error"],
  ])("reads exit code %s as %s", (code, status) => {
    const meta = { exit_code_by_key: { "a.x_f__mutmut_4": code, "a.x_g__mutmut_1": 1 } };
    expect(parseMeta(meta, [mutant("a.x_f", 4)])).toEqual([
      { file: "src/a.py", line: 4, mutator: "a.x_f__mutmut_4", status, replacement: "return 1", killedBy: [] },
    ]);
  });

  it("fails without results", () => {
    expect(() => parseMeta(undefined, [mutant("a.x_f", 1)])).toThrow("no exit codes");
  });
});

describe("parseListedMutants", () => {
  it("reads the output of the helper", () => {
    const listed = [mutant("a.xǁCartǁtotal", 2)];
    expect(parseListedMutants(JSON.parse(JSON.stringify(listed)))).toEqual(listed);
  });
});

describe("mutantPatterns", () => {
  it("uses a pattern only for a function that is selected as a whole", () => {
    const listed = [mutant("a.x_f", 1), mutant("a.x_f", 2), mutant("a.x_f2", 1), mutant("a.x_f2", 2)];
    expect(mutantPatterns(listed, listed.slice(0, 3))).toEqual(["a.x_f__mutmut_*", "a.x_f2__mutmut_1"]);
  });
});

describe("mutmutConfig", () => {
  const paths = { sources: ["src"], others: ["tests", "tox.ini"], changed: ["src/[id].py"] };

  it("replaces the repository's own settings and keeps the rest", () => {
    const toml = '[project]\nname = "x"\n\n[tool.mutmut]\nalso_copy = [\n  "data",\n]\n[tool.pytest]\naddopts = ["-q"]\n';
    expect(mutmutConfig(toml, paths, { isolation: "fork", everything: false })).toBe(`[project]
name = "x"

[tool.pytest]
addopts = ["-q"]

[tool.mutmut]
source_paths = ["src"]
also_copy = ["tests","tox.ini"]
only_mutate = ["src/[[]id].py"]
process_isolation = "fork"
pytest_add_cli_args = ["--no-cov","-p","no:cacheprovider","-o","disable_test_id_escaping_and_forfeit_all_rights_to_community_support=true"]
`);
  });

  it("can mutate every file", () => {
    expect(mutmutConfig("", paths, { isolation: "forkserver", everything: true })).not.toContain("only_mutate");
  });
});
