import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { findPython } from "../../src/git/executable.ts";

/**
 * Stands in for the Python of the environment. Every call is recorded in $FAKE_CALLS.
 *
 * - `-m venv` creates an environment with this program in it.
 * - `-m pytest` writes $FAKE_REPORT, or the entry for this call when it is a list of lists.
 * - The helper that uses only the standard library runs in the real Python.
 * - The list of mutants has one on every line of each function after the first.
 * - `mutmut run` kills them all. $FAKE_MUTMUT is a list with the output of failed runs, in order;
 *   "hang" never ends.
 */
const FAKE_PYTHON = `#!${process.execPath}
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const { basename, dirname, join } = require("node:path");
const args = process.argv.slice(2);
const log = process.env.FAKE_CALLS;
const calls = fs.existsSync(log) ? fs.readFileSync(log, "utf8").trim().split("\\n").map((line) => JSON.parse(line)) : [];
const tool = args[0] === "-m" ? args[1] : basename(args[0]);
const previous = calls.filter((call) => call.tool === tool).length;
const pyproject = tool === "mutmut" ? fs.readFileSync("pyproject.toml", "utf8") : undefined;
const entries = tool === "mutmut" ? fs.readdirSync(".") : undefined;
fs.appendFileSync(log, JSON.stringify({ tool, args, pyproject, entries, token: process.env.SONAR_TOKEN, own: process.env.MY_SECRET }) + "\\n");

const tools = {
  venv: () => {
    const bin = join(args.at(-1), "bin");
    fs.mkdirSync(bin, { recursive: true });
    fs.copyFileSync(__filename, join(bin, "python"));
    fs.writeFileSync(join(bin, "pip"), "");
  },
  pip: () => {},
  pytest: () => {
    const reports = JSON.parse(process.env.FAKE_REPORT ?? "null");
    const report = Array.isArray(reports?.[0]) ? reports[previous] : reports;
    if (report) fs.writeFileSync(process.env.NIGHTAUDIT_PYTEST_REPORT, JSON.stringify(report));
    if (process.env.FAKE_EXIT) { console.error("pytest crashed"); process.exit(Number(process.env.FAKE_EXIT)); }
  },
  "py_changed_functions.py": () => {
    const { status } = spawnSync(${JSON.stringify(findPython())}, args, { stdio: "inherit" });
    process.exit(status);
  },
  "py_list_mutants.py": () => {
    const mutants = JSON.parse(fs.readFileSync(args[1], "utf8")).flatMap(({ path, functions }) =>
      functions.flatMap(({ name, start, end }) =>
        Array.from({ length: end - start }, (_, i) => ({
          file: path, function: name, name: name + "__mutmut_" + (i + 1), start: start + i + 1, end: start + i + 1, replacement: "pass",
        })),
      ),
    );
    fs.writeFileSync(join(dirname(log), "listed.json"), JSON.stringify(mutants));
    console.log(JSON.stringify(mutants));
  },
  mutmut: () => {
    const failure = JSON.parse(process.env.FAKE_MUTMUT ?? "[]")[previous];
    if (failure === "hang") { setInterval(() => {}, 1000); return; }
    fs.mkdirSync("mutants");
    if (failure) { console.log("\\r- Running\\r| Running clean tests\\n" + failure); process.exit(1); }
    const codes = {};
    for (const { file, name } of JSON.parse(fs.readFileSync(join(dirname(log), "listed.json"), "utf8"))) (codes[file] ??= {})[name] = 1;
    for (const [file, exit_code_by_key] of Object.entries(codes)) {
      fs.mkdirSync(join("mutants", dirname(file)), { recursive: true });
      fs.writeFileSync(join("mutants", file + ".meta"), JSON.stringify({ exit_code_by_key }));
    }
  },
};
tools[tool]();
`;

export interface FakeCall {
  tool: string;
  args: string[];
  /** For mutmut: the configuration and the directory it ran with. */
  pyproject?: string;
  entries?: string[];
  token?: string;
  own?: string;
}

/** A Python repository in a temporary directory, with a stand-in for Python and its tools. */
export class PythonRepo {
  readonly #root = realpathSync(mkdtempSync(join(tmpdir(), "nightaudit-python-")));
  readonly dir = join(this.#root, "repo");
  /** Path of the fake Python, outside the repository. */
  readonly python = join(this.#root, "python3");
  readonly log = join(this.#root, "calls.jsonl");

  constructor() {
    writeFileSync(this.python, FAKE_PYTHON);
    chmodSync(this.python, 0o755);
    mkdirSync(this.dir);
  }

  write(path: string, contents: string): void {
    mkdirSync(dirname(join(this.dir, path)), { recursive: true });
    writeFileSync(join(this.dir, path), contents);
  }

  /** Adds the environment that `install` would create. */
  addVenv(): void {
    this.write(".nightaudit/venv/bin/python", FAKE_PYTHON);
    chmodSync(join(this.dir, ".nightaudit/venv/bin/python"), 0o755);
    this.write(".nightaudit/venv/bin/pip", "");
  }

  calls(tool: string): FakeCall[] {
    if (!existsSync(this.log)) return [];
    const lines = readFileSync(this.log, "utf8").trim().split("\n");
    return lines.map((line) => JSON.parse(line) as FakeCall).filter((call) => call.tool === tool);
  }

  remove(): void {
    rmSync(this.#root, { recursive: true, force: true });
  }
}
