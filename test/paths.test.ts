import { describe, expect, it } from "vitest";
import { siblingScript } from "../src/paths.ts";

describe("siblingScript", () => {
  it("keeps the .ts extension in the source tree", () => {
    expect(siblingScript("file:///repo/src/cli/drill.ts", "../drill/fixture-process")).toBe("/repo/src/drill/fixture-process.ts");
  });

  it("takes the .js extension in the build", () => {
    expect(siblingScript("file:///repo/dist/cli/schedule.js", "index")).toBe("/repo/dist/cli/index.js");
  });
});
