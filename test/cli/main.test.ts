import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import packageJson from "../../package.json" with { type: "json" };
import { main } from "../../src/cli/main.ts";

async function runMain(argv: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await main(argv, { out: (line) => out.push(line), err: (line) => err.push(line) });
  return { code, out: out.join("\n"), err: err.join("\n") };
}

describe("main", () => {
  it("prints help and succeeds", async () => {
    expect(await runMain([])).toMatchObject({ code: 0, out: expect.stringContaining("Usage:") as string, err: "" });
  });

  it("prints the package version", async () => {
    expect(await runMain(["--version"])).toEqual({ code: 0, out: packageJson.version, err: "" });
  });

  it("reports usage errors with exit code 2", async () => {
    expect(await runMain(["replay"])).toMatchObject({ code: 2, out: "" });
    expect(await runMain(["deploy"])).toMatchObject({
      code: 2,
      out: "",
      err: expect.stringContaining("Unknown command: deploy") as string,
    });
  });

  it("fails for a stub command", async () => {
    expect(await runMain(["drill"])).toEqual({ code: 1, out: "", err: "nightaudit drill: not implemented yet" });
  });

  it("runs as a script under plain Node", () => {
    const entry = fileURLToPath(new URL("../../src/cli/index.ts", import.meta.url));
    const stdout = execFileSync(process.execPath, [entry, "--version"], { encoding: "utf8", timeout: 10_000 });
    expect(stdout.trim()).toBe(packageJson.version);
  }, 15_000);
});
