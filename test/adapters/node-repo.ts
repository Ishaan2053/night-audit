import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

/**
 * Writes the report in $FAKE_REPORT, records how it was called, and exits with $FAKE_EXIT.
 * The report can be a list, with one entry per call.
 */
const FAKE_RUNNER = `
const { appendFileSync, existsSync, readFileSync, writeFileSync } = require("node:fs");
const calls = existsSync("calls.jsonl") ? readFileSync("calls.jsonl", "utf8").trim().split("\\n").length : 0;
appendFileSync("calls.jsonl", JSON.stringify({ args: process.argv.slice(2), token: process.env.SONAR_TOKEN, own: process.env.MY_SECRET }) + "\\n");
const target = process.argv.find((arg) => arg.startsWith("--outputFile=") || arg.startsWith("output="));
const output = target.slice(target.indexOf("=") + 1);
const reports = JSON.parse(process.env.FAKE_REPORT ?? "null");
const report = Array.isArray(reports) ? reports[calls] : reports;
if (report) writeFileSync(output, JSON.stringify(report));
if (process.env.FAKE_EXIT) { console.error("runner crashed"); process.exit(Number(process.env.FAKE_EXIT)); }
`;

/**
 * Finds one mutant on every line of each range. $FAKE_STRYKER makes it fail: "serve-error",
 * "serve-exit", "serve-garbage", "run-error" or "run-silent". With "run-unrelated" it writes no
 * report while the filter for related tests is on. The config of every run goes to runs.jsonl.
 */
const FAKE_STRYKER = `
const { appendFileSync, copyFileSync, readFileSync, writeFileSync } = require("node:fs");
const mode = process.env.FAKE_STRYKER;
const planned = (config) => {
  const files = {};
  for (const pattern of config.mutate) {
    const [, file, start, end] = /^(.*):(\\d+)-(\\d+)$/.exec(pattern);
    for (let line = Number(start); line <= Number(end); line += 1) {
      (files[file] ??= { mutants: [] }).mutants.push({ mutatorName: "é", status: "Killed", location: { start: { line }, end: { line } } });
    }
  }
  return files;
};
if (process.argv[2] === "run") {
  const config = JSON.parse(readFileSync(process.argv[3], "utf8"));
  copyFileSync(process.argv[3], "used-config.json");
  appendFileSync("runs.jsonl", JSON.stringify(config) + "\\n");
  if (mode === "run-error") { console.log("ERROR the initial test run failed"); process.exit(1); }
  const silent = mode === "run-silent" || (mode === "run-unrelated" && config.vitest?.related);
  if (!silent) writeFileSync(config.jsonReporter.fileName, JSON.stringify({ files: planned(config) }));
} else {
  if (mode === "serve-exit") { console.error("no such channel"); process.exit(1); }
  const send = (message) => {
    const body = Buffer.from(JSON.stringify(message));
    const bytes = Buffer.concat([Buffer.from("Content-Length: " + body.length + "\\r\\n\\r\\n"), body]);
    process.stdout.write(bytes.subarray(0, 30));
    setTimeout(() => process.stdout.write(bytes.subarray(30)), 20);
  };
  let input = "";
  process.stdin.on("data", (chunk) => {
    input += chunk;
    if (!input.includes('"discover"')) return;
    if (mode === "serve-garbage") { process.stdout.write("hello\\r\\n\\r\\n"); return; }
    if (mode === "serve-error") { send({ id: 2, error: { message: "bad config" } }); return; }
    const config = JSON.parse(readFileSync(/"configFilePath":"([^"]+)"/.exec(input)[1], "utf8"));
    send({ id: 2, result: { files: planned(config) } });
  });
}
`;

/** A Node repository in a temporary directory, with stand-ins for the tools it can install. */
export class NodeRepo {
  readonly dir = realpathSync(mkdtempSync(join(tmpdir(), "nightaudit-node-")));

  write(path: string, contents: string): void {
    mkdirSync(dirname(join(this.dir, path)), { recursive: true });
    writeFileSync(join(this.dir, path), contents);
  }

  read(path: string): unknown {
    return JSON.parse(readFileSync(join(this.dir, path), "utf8"));
  }

  /** How the fake test runner was called. */
  calls(): unknown[] {
    return this.#readLines("calls.jsonl");
  }

  /** The config of every run of the fake Stryker. */
  strykerRuns(): unknown[] {
    return this.#readLines("runs.jsonl");
  }

  #readLines(path: string): unknown[] {
    const lines = readFileSync(join(this.dir, path), "utf8").trim().split("\n");
    return lines.map((line) => JSON.parse(line) as unknown);
  }

  /** `version` is the one of Mocha, whose script is found through its `bin` entry. */
  addRunner(runner: "vitest" | "jest" | "mocha", version = "11.8.0"): void {
    this.write("package.json", JSON.stringify({ devDependencies: { [runner]: "1" } }));
    const manifest = runner === "mocha" ? { version, bin: { mocha: "./bin/mocha.js", _mocha: "./bin/_mocha" } } : {};
    this.write(`node_modules/${runner}/package.json`, JSON.stringify(manifest));
    if (runner === "jest") this.write("node_modules/jest/bin/jest.js", FAKE_RUNNER);
    else if (runner === "mocha") this.write("node_modules/mocha/bin/mocha.js", FAKE_RUNNER);
    else this.write("node_modules/vitest/vitest.mjs", `import { createRequire } from "node:module";\nconst require = createRequire(import.meta.url);${FAKE_RUNNER}`);
  }

  /** Adds Stryker and its Vitest, Mocha and TAP plugins to `root`, a directory with a node_modules. */
  addStryker(version: string, root = "."): void {
    for (const name of ["core", "vitest-runner", "mocha-runner", "tap-runner"]) {
      this.write(`${root}/node_modules/@stryker-mutator/${name}/package.json`, JSON.stringify({ version }));
    }
    this.write(`${root}/node_modules/@stryker-mutator/core/bin/stryker.js`, FAKE_STRYKER);
  }

  remove(): void {
    rmSync(this.dir, { recursive: true, force: true });
  }
}
