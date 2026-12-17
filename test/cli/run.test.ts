import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { configuredAdapters } from "../../src/cli/run.ts";
import { LANGUAGES, parseConfig, type Language } from "../../src/config/schema.ts";

const fixture = (name: string): string => fileURLToPath(new URL(`../fixtures/${name}`, import.meta.url));

function detected(language: Language): boolean[] {
  const sonar = { organization: "acme", projectKey: "acme_shop" };
  const adapters = configuredAdapters(parseConfig({ repo: "acme/shop", sonar, language }), "/unused");
  return ["ts-sample", "py-sample"].map((name) => adapters.detect(fixture(name)) !== undefined);
}

describe("configuredAdapters", () => {
  it("follows the language setting", () => {
    expect(LANGUAGES.map((language) => [language, ...detected(language)])).toEqual([
      ["auto", true, true],
      ["typescript", true, false],
      ["python", false, true],
    ]);
  });
});
