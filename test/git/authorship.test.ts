import { describe, expect, it } from "vitest";
import { authorKind, parsePerson, type AuthorKind } from "../../src/git/authorship.ts";

const jane = { name: "Jane", email: "jane@example.com" };

describe("authorKind", () => {
  it.each<[string, AuthorKind]>([
    ["renovate[bot] <29139614+renovate[bot]@users.noreply.github.com>", "bot"],
    ["dependabot[bot] <support@github.com>", "bot"],
    ["dependabot[bot] <49699333+dependabot[bot]@users.noreply.github.com>", "bot"],
    ["github-actions[bot] <41898282+github-actions[bot]@users.noreply.github.com>", "bot"],
    ["Release Robot <41898282+github-actions[bot]@users.noreply.github.com>", "bot"],
    ["Claude <noreply@anthropic.com>", "agent"],
    ["Claude Opus 4.5 <someone@example.com>", "agent"],
    ["claude[bot] <209825114+claude[bot]@users.noreply.github.com>", "agent"],
    ["Copilot <198982749+Copilot@users.noreply.github.com>", "agent"],
    ["copilot-swe-agent[bot] <1+copilot-swe-agent[bot]@users.noreply.github.com>", "agent"],
    ["Someone <1+copilot-swe-agent[bot]@users.noreply.github.com>", "agent"],
    ["devin-ai-integration[bot] <2+devin-ai-integration[bot]@users.noreply.github.com>", "agent"],
    ["google-labs-jules[bot] <3+google-labs-jules[bot]@users.noreply.github.com>", "agent"],
    ["Cursor <cursoragent@cursor.com>", "agent"],
    ["Codex <codex@openai.com>", "agent"],
    ["Jane (aider) <jane@example.com>", "agent"],
    ["Tirion <tirion@example.com>", "agent"],
    ["Claude Dupont <claude@example.com>", "human"],
    ["Claude <claude@example.fr>", "human"],
    ["Devin Smith <devin@example.com>", "human"],
    ["Abbot <abbot@users.noreply.github.com>", "human"],
    ["Jane", "human"],
  ])("takes the author %s for %s", (value, kind) => {
    expect(authorKind({ author: parsePerson(value), coAuthors: [jane] })).toBe(kind);
  });

  it("takes a person's commit with an agent as co-author for the agent's", () => {
    const claudeCode = parsePerson("Claude <noreply@anthropic.com>");
    expect(authorKind({ author: jane, coAuthors: [jane, claudeCode] })).toBe("agent");
    expect(authorKind({ author: parsePerson("renovate[bot] <bot@renovateapp.com>"), coAuthors: [claudeCode] })).toBe("agent");
  });

  it("takes a person's commit with a bot as co-author for the person's", () => {
    expect(authorKind({ author: jane, coAuthors: [parsePerson("dependabot[bot] <support@github.com>")] })).toBe("human");
  });
});

describe("parsePerson", () => {
  it("splits name and address", () => {
    expect(parsePerson(" Jane Doe <jane@example.com> ")).toEqual({ name: "Jane Doe", email: "jane@example.com" });
    expect(parsePerson("Jane")).toEqual({ name: "Jane", email: "" });
  });
});
