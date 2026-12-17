import { tmpdir } from "node:os";
import { describe, expect, it, vi } from "vitest";
import { openGit, runCommand } from "../../src/git/command.ts";

function node(script: string, timeoutMs = 10_000, env: NodeJS.ProcessEnv = {}) {
  return runCommand(process.execPath, ["-e", script], { label: "tool", timeoutMs, env });
}

describe("runCommand", () => {
  it("returns standard output and closes standard input", async () => {
    await expect(node("process.stdin.resume().on('end', () => console.log(process.env.X))", 10_000, { X: "1" })).resolves.toBe(
      "1\n",
    );
  });

  it("reports the exit code and standard error without credentials in URLs", async () => {
    const script = "console.error('no access to https://user:secret@github.com/a/b'); process.exit(3)";
    await expect(node(script)).rejects.toThrow("tool failed (3): no access to https://***@github.com/a/b");
  });

  it("stops a command that takes too long", async () => {
    await expect(node("setInterval(() => {}, 1000)", 200)).rejects.toThrow("tool timed out after 200 ms");
  });

  it("tells a timeout from another failure", async () => {
    await expect(node("setInterval(() => {}, 1000)", 200)).rejects.toMatchObject({ label: "tool", timedOut: true });
    await expect(node("process.exit(3)")).rejects.toMatchObject({ label: "tool", timedOut: false });
  });

  it("reports a program that does not exist", async () => {
    const run = runCommand("/missing/tool", [], { label: "tool", timeoutMs: 1000 });
    await expect(run).rejects.toThrow("tool failed (ENOENT)");
  });
});

describe("openGit", () => {
  it("ignores the repository of a surrounding git hook", async () => {
    vi.stubEnv("GIT_DIR", "/somewhere/else");
    try {
      await expect(openGit(tmpdir()).run(["rev-parse", "--git-dir"])).rejects.toThrow(/git rev-parse failed \(128\)(?!.*else)/);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
