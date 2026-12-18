import { describe, expect, it } from "vitest";
import { nodeTestCommand, pythonTestCommand, shellPath } from "../../src/adapters/test-command.ts";

const FILE = "test/price.test.ts";

describe("nodeTestCommand", () => {
  it.each([
    ["pnpm", true, "vitest", `pnpm install && pnpm exec vitest run ${FILE}`],
    ["npm", true, "jest", `npm ci && npx --no-install jest --runTestsByPath ${FILE}`],
    ["npm", false, "jest", `npm install && npx --no-install jest --runTestsByPath ${FILE}`],
    ["npm", false, "vitest", `npm install && npx --no-install vitest run ${FILE}`],
    ["yarn", true, "vitest", `yarn install && yarn run vitest run ${FILE}`],
    ["yarn", false, "jest", `yarn install && yarn run jest --runTestsByPath ${FILE}`],
    ["pnpm", true, "mocha", `pnpm install && pnpm exec mocha ${FILE}`],
    ["pnpm", true, "node", `pnpm install && node --test ${FILE}`],
    ["npm", true, "node", `npm ci && node --test ${FILE}`],
  ] as const)("%s, lockfile %s, %s", (packageManager, hasLockfile, testRunner, expected) => {
    expect(nodeTestCommand({ packageManager, hasLockfile, testRunner }, FILE)).toBe(expected);
  });

  it("has no test name filter", () => {
    expect(nodeTestCommand({ packageManager: "pnpm", hasLockfile: true, testRunner: "vitest" }, FILE)).not.toContain(" -t");
  });

  it("has no command for a path that cannot be on one line", () => {
    expect(nodeTestCommand({ packageManager: "pnpm", hasLockfile: true, testRunner: "vitest" }, "test/a\nb.test.ts")).toBeUndefined();
  });
});

describe("pythonTestCommand", () => {
  it("runs pytest on the file", () => {
    expect(pythonTestCommand("tests/test_price.py")).toBe("python -m pytest tests/test_price.py");
  });

  it("quotes the path", () => {
    expect(pythonTestCommand("tests/test price.py")).toBe("python -m pytest 'tests/test price.py'");
  });

  it("has no command for a path with a newline", () => {
    expect(pythonTestCommand("tests/a\n.py")).toBeUndefined();
  });
});

describe("shellPath", () => {
  it.each([
    ["test/@scope/a-b_c.test.ts", "test/@scope/a-b_c.test.ts"],
    ["test/a b.test.ts", "'test/a b.test.ts'"],
    ["test/it's.test.ts", String.raw`'test/it'\''s.test.ts'`],
    ["test/$(x).test.ts", "'test/$(x).test.ts'"],
    ["test/`x`.test.ts", "'test/`x`.test.ts'"],
    ["-rf.test.ts", "./-rf.test.ts"],
    ["-a b.test.ts", "'./-a b.test.ts'"],
  ])("writes %j as %s", (path, expected) => {
    expect(shellPath(path)).toBe(expected);
  });

  it.each(["test/a\nb.ts", "test/a\rb.ts", "test/a\tb.ts", "test/a\u0000b.ts", "test/a\u007fb.ts", ""])("refuses %j", (path) => {
    expect(shellPath(path)).toBeUndefined();
  });

  it("gives a word that the shell reads back as the path", async () => {
    const { execFileSync } = await import("node:child_process");
    for (const path of ["test/it's a $(x) `y` \\z.ts", "-n.ts"]) {
      const word = shellPath(path) ?? "";
      const echoed = execFileSync("/bin/sh", ["-c", `printf '%s' ${word}`], { encoding: "utf8", timeout: 5000 });
      expect(echoed).toBe(path.startsWith("-") ? `./${path}` : path);
    }
  });
});
