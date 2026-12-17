import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { isLive, start } from "./live.ts";

const SCRIPT = fileURLToPath(new URL("../../scripts/pull-the-plug.sh", import.meta.url));

// Real processes, git, Omega and ledger. GitHub, SonarQube, Tirion and the test tools are fakes.
describe.skipIf(!isLive)("acceptance (c): the pull-the-plug drill", () => {
  it("passes when it is started as the README says", { timeout: 360_000 }, async () => {
    expect(await start(SCRIPT, [], tmpdir(), 300_000)).toBe(0);
  });
});
