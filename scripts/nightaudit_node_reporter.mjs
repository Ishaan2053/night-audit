// Test reporter for Node's built-in test runner, used by Night Audit:
//   node --test --test-reporter=<this file> --test-reporter-destination=<report> <test files>
// Node has no JSON reporter and loads a reporter through its default export. It writes one JSON line
// per test: { file, name, status, failure }. `file` is absolute; `name` joins the names of the
// enclosing suites and the test with spaces. A file that does not load is one failed test with an
// empty name.

import { resolve } from "node:path";

/** Node reports a file that does not load as a test at the top named like the file's path. */
function isFileTest(data) {
  return data.nesting === 0 && typeof data.file === "string" && resolve(String(data.name)) === data.file;
}

function statusOf(type, data) {
  const off = (value) => value !== undefined && value !== false;
  if (off(data.skip) || off(data.todo)) return "skipped";
  return type === "test:pass" ? "passed" : "failed";
}

function result(type, data, names) {
  const status = statusOf(type, data);
  const name = isFileTest(data) ? "" : [...names.slice(0, data.nesting), data.name].join(" ");
  const line = { file: data.file ?? "", name, status };
  if (status === "failed") line.failure = String(data.details?.error?.message ?? "");
  return `${JSON.stringify(line)}\n`;
}

/** Reads Node's test events, `{ type, data }`. */
export default async function* nightauditReporter(source) {
  // Children are reported before their parent, so a test's outer names are kept from `test:start`.
  const names = [];
  for await (const { type, data } of source) {
    if (type === "test:start") {
      names[data.nesting] = data.name;
    } else if ((type === "test:pass" || type === "test:fail") && data.details?.type !== "suite") {
      yield result(type, data, names);
    }
  }
}
