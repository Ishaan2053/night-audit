import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import packageJson from "../../package.json" with { type: "json" };
import { main } from "../../src/cli/main.ts";

async function runMain(argv: string[], cwd = process.cwd()) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await main(argv, { out: (line) => out.push(line), err: (line) => err.push(line) }, { cwd, env: {} });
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

  it.each(["run", "status", "report"])("passes the folder to %s", async (name) => {
    const cwd = fileURLToPath(new URL("../fixtures", import.meta.url));
    expect(await runMain([name], cwd)).toEqual({ code: 1, out: "", err: expect.stringContaining(`nightaudit ${name}: Invalid nightaudit.yml`) as string });
  });

  it("starts without loading Omega, which takes seconds", () => {
    const entry = fileURLToPath(new URL("../../src/cli/index.ts", import.meta.url));
    const hook = `import { registerHooks } from "node:module";
      registerHooks({ resolve(name, context, next) {
        if (name.startsWith("@future-agi/")) throw new Error("loaded " + name + " from " + context.parentURL);
        return next(name, context);
      } });`;
    const args = ["--import", `data:text/javascript,${encodeURIComponent(hook)}`, entry, "--version"];
    const stdout = execFileSync(process.execPath, args, { encoding: "utf8", timeout: 10_000 });
    expect(stdout.trim()).toBe(packageJson.version);
  }, 15_000);

  it("runs as a script under plain Node", () => {
    const entry = fileURLToPath(new URL("../../src/cli/index.ts", import.meta.url));
    const stdout = execFileSync(process.execPath, [entry, "--version"], { encoding: "utf8", timeout: 10_000 });
    expect(stdout.trim()).toBe(packageJson.version);
  }, 15_000);
});
