import { describe, expect, it } from "vitest";
import { NO_MESSAGE, readableOutput } from "../../src/report/test-output.ts";

const TREE = "/home/ann/shop/.nightaudit/worktrees/7960bd8-mutator";
const RUNNER = `file://${TREE}/node_modules/.pnpm/@vitest+runner@4.1.9/node_modules/@vitest/runner/dist/chunk-artifact.js`;

describe("readableOutput", () => {
  it("drops the runner's and Node's stack lines and shows paths in the repository", () => {
    const output = [
      "AssertionError: expected 1 to be 2",
      `    at ${TREE}/test/glob.spec.ts:702:3`,
      `    at register (${TREE}/test/glob.spec.ts:54:7)`,
      `    at Object.add (file://${TREE}/src/add.ts:3:1)`,
      `    at chain (${RUNNER}:599:14)`,
      `    at ${RUNNER}:1889:40`,
      "    at process.processTicksAndRejections (node:internal/process/task_queues:95:5)",
      "    at node:internal/main/run_main_module:36:49",
      "    at async node:internal/modules/esm/loader:1:1",
    ].join("\n");
    expect(readableOutput(output)).toBe(
      [
        "AssertionError: expected 1 to be 2",
        "    at test/glob.spec.ts:702:3",
        "    at register (test/glob.spec.ts:54:7)",
        "    at Object.add (src/add.ts:3:1)",
      ].join("\n"),
    );
  });

  it.each([
    ["the placeholder", "Error: STACK_TRACE_ERROR"],
    ["the placeholder alone", "STACK_TRACE_ERROR"],
    ["a bare error", "Error: "],
    ["nothing", ""],
  ])("says that there is no message for %s", (_name, message) => {
    expect(readableOutput(message)).toBe(NO_MESSAGE);
    expect(readableOutput(`${message}\n    at task (${RUNNER}:1784:27)\n    at ${TREE}/test/a.spec.ts:7:3`)).toBe(`${NO_MESSAGE}\n    at test/a.spec.ts:7:3`);
  });

  it("keeps a message, also one that names the placeholder, a package or indented prose", () => {
    for (const text of [
      "Error: expected STACK_TRACE_ERROR to be gone",
      "TypeError",
      "cannot find node_modules/x\n\nexpected\n  at least one item",
      "E   assert 1 == 2\n\ntest/test_a.py:3: AssertionError",
      "no worktree: /home/ann/my shop/src/a.ts",
    ]) {
      expect(readableOutput(text)).toBe(text);
    }
  });

  it("shortens a worktree path in a message too, and drops a last stack line that was cut", () => {
    expect(readableOutput(`Error: cannot read "${TREE}/data/a.json"\n    at chain (file:///home/ann/shop/.nightaudit/work`)).toBe('Error: cannot read "data/a.json"');
    expect(readableOutput(`Error: x\n    at chain (/home/ann/cut\n    at ${TREE}/a.ts:1:2`)).toBe("Error: x\n    at chain (/home/ann/cut\n    at a.ts:1:2");
  });
});
