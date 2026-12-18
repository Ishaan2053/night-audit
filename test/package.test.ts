import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

interface Manifest {
  private?: boolean;
  bin?: Record<string, string>;
  files?: string[];
  scripts?: Record<string, string>;
}

const manifest = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as Manifest;

describe("package.json for npx from GitHub", () => {
  it("starts the built CLI", () => {
    expect(manifest.bin).toEqual({ nightaudit: "dist/cli/index.js" });
  });

  it("ships the build and the helper scripts", () => {
    expect(manifest.files).toEqual(["dist", "scripts/*.py", "scripts/*.mjs"]);
  });

  it("builds in prepare, which npm runs for a git dependency, and stays unpublished", () => {
    expect(manifest.scripts?.["prepare"]).toBe("tsc -p tsconfig.build.json");
    expect(manifest.scripts?.["build"]).toBe("rm -rf dist && tsc -p tsconfig.build.json");
    expect(manifest.private).toBe(true);
  });
});
