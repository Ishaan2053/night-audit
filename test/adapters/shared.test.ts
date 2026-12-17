import { describe, expect, it } from "vitest";
import { withoutSecrets } from "../../src/adapters/shared.ts";

describe("withoutSecrets", () => {
  it("unsets the keys of Future AGI and the given names", () => {
    const env = { FI_API_KEY: "a", FI_SECRET_KEY: "b", MY_HOOK: "c", OTHER: "d", ...withoutSecrets(["MY_HOOK"]) };
    expect(env).toEqual({ OTHER: "d" });
  });
});
