import { describe, expect, it } from "vitest";
import { isAgentAuthored, parsePerson } from "../../src/git/authorship.ts";

const jane = { name: "Jane", email: "jane@example.com" };

describe("isAgentAuthored", () => {
  it.each([
    "Claude <noreply@anthropic.com>",
    "Claude Opus 4.5 <someone@example.com>",
    "Copilot <198982749+Copilot@users.noreply.github.com>",
    "copilot-swe-agent[bot] <1+copilot-swe-agent[bot]@users.noreply.github.com>",
    "Cursor <cursoragent@cursor.com>",
    "Codex <codex@openai.com>",
    "Jane (aider) <jane@example.com>",
    "dependabot[bot] <support@github.com>",
    "Tirion <tirion@example.com>",
  ])("recognises %s as author and as co-author", (value) => {
    const agent = parsePerson(value);
    expect(isAgentAuthored({ author: agent, coAuthors: [] })).toBe(true);
    expect(isAgentAuthored({ author: jane, coAuthors: [jane, agent] })).toBe(true);
  });

  it.each([
    "Claude Dupont <claude@example.com>",
    "Claude <claude@example.fr>",
    "Devin Smith <devin@example.com>",
    "Abbot <abbot@users.noreply.github.com>",
    "Jane",
  ])("takes %s for a person", (value) => {
    expect(isAgentAuthored({ author: parsePerson(value), coAuthors: [jane] })).toBe(false);
  });
});

describe("parsePerson", () => {
  it("splits name and address", () => {
    expect(parsePerson(" Jane Doe <jane@example.com> ")).toEqual({ name: "Jane Doe", email: "jane@example.com" });
    expect(parsePerson("Jane")).toEqual({ name: "Jane", email: "" });
  });
});
