import { describe, expect, it } from "vitest";
import { createAgents } from "../../src/agents/run-agent.ts";
import { parseConfig } from "../../src/config/schema.ts";
import { isLive } from "./live.ts";

// One real question to Claude, on the plan that `claude` is signed in to.
describe.skipIf(!isLive)("an agent on a Claude plan", () => {
  it("answers with the schema", { timeout: 400_000 }, async () => {
    const sonar = { organization: "acme", projectKey: "acme_shop" };
    const config = parseConfig({ repo: "acme/shop", sonar, agents: { model: "claude-plan" } });
    const answer = await createAgents({ config: config.agents })?.ask({
      name: "live",
      commit: "0000000",
      instructions: "You do arithmetic.",
      input: "What is 6 times 7?",
      schema: { type: "object", properties: { result: { type: "integer" } }, required: ["result"], additionalProperties: false },
      parse: (value) => (value as { result: number }).result,
    });
    console.log(answer?.use);
    expect(answer).toMatchObject({ source: "model", value: 42 });
    expect(answer?.use.tokens).toBeGreaterThan(0);
  });
});
