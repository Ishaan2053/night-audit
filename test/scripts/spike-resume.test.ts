import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { appendOnce, runSpike } from "../../scripts/spike-resume.ts";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "nightaudit-spike-"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const readLog = () => readFileSync(join(dir, "spike.log"), "utf8");

describe("appendOnce", () => {
  it("writes a key once and tells keys with a common prefix apart", () => {
    const file = join(dir, "spike.log");
    expect(appendOnce(file, "step-10")).toBe(true);
    expect(appendOnce(file, "step-1")).toBe(true);
    expect(appendOnce(file, "step-1")).toBe(false);
    expect(readLog()).toBe("step-10\nstep-1\n");
  });
});

describe("runSpike", () => {
  it("continues at the unfinished step without repeating a line", async () => {
    // Stop the first run inside step 2, after its line is written and before it is checkpointed.
    const interrupted = await runSpike({
      dir,
      stepMs: 0,
      log: (line) => {
        if (line === "step-2: finished") throw new Error("stopped");
      },
    });
    expect(interrupted).toBe("failed");
    expect(readLog()).toBe("step-1\nstep-2\n");

    const lines: string[] = [];
    const log = (line: string) => {
      lines.push(line);
    };
    expect(await runSpike({ dir, stepMs: 0, log })).toBe("succeeded");
    expect(lines.filter((line) => line.startsWith("step-1"))).toEqual([]);
    expect(lines).toContain("step-2: line already there, not repeated; working");
    expect(readLog()).toBe("step-1\nstep-2\nstep-3\n");
  });

  it("does nothing when the workflow has already finished", async () => {
    await runSpike({ dir, stepMs: 0, log: () => undefined });
    writeFileSync(join(dir, "spike.log"), "");
    expect(await runSpike({ dir, stepMs: 0, log: () => undefined })).toBe("succeeded");
    expect(readLog()).toBe("");
  });
});
