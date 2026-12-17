import { beforeEach, describe, expect, it } from "vitest";
import { runSpike } from "../../scripts/spike-sonar-mcp.ts";
import { FakeMcp } from "../sonar/fake-mcp.ts";

const TOKEN = "fake-user-token";
const ARGS = ["--organization", "acme", "--project", "Acme_shop"];
const SEARCH = "search_sonar_issues_in_projects";

let server: FakeMcp;
let lines: string[];
beforeEach(() => {
  server = new FakeMcp();
  server.tools.set(SEARCH, { content: [{ type: "text", text: "1 issue" }], structuredContent: { issues: [], paging: {} } });
  server.tools.set("show_rule", { content: [{ type: "text", text: "Unused assignments" }] });
  lines = [];
});

function spike(args = ARGS, token: string | undefined = TOKEN): Promise<boolean> {
  return runSpike({ args, token, fetch: server.fetch, log: (line) => lines.push(line) });
}

describe("runSpike", () => {
  it("prints the tools and what each call returned", async () => {
    expect(await spike()).toBe(true);
    expect(lines).toEqual([
      `tools (2): ${SEARCH}, show_rule`,
      `${SEARCH}: structuredContent yes`,
      "  top-level keys: issues, paging",
      "  text: 1 issue",
      "show_rule: structuredContent no",
      "  top-level keys: none",
      "  text: Unused assignments",
      "sonar-mcp: PASS",
    ]);
    expect(server.calls.map((call) => call["arguments"])).toEqual([
      { projectKeys: ["Acme_shop"], pageSize: 1 },
      { key: "typescript:S1854" },
    ]);
    expect(server.closed).toBe(true);
  });

  it("asks about a file only with --file, and only tools that exist", async () => {
    server.tools.set("get_duplications", { content: [] });
    expect(await spike([...ARGS, "--file", "src/price.ts"])).toBe(true);
    expect(server.calls.at(-1)).toMatchObject({ name: "get_duplications", arguments: { key: "Acme_shop:src/price.ts" } });
    expect(lines).toContain("get_file_coverage_details: not offered by the server");
  });

  it("hides the token and both keys, also where the text is cut", async () => {
    const text = `${TOKEN} acme acme_shop ${"x".repeat(465)}Acme_shop`;
    server.tools.set(SEARCH, { content: [{ type: "text", text }], structuredContent: { Acme_shop: 1 } });
    expect(await spike()).toBe(true);
    const output = lines.join("\n");
    expect(output).toContain("<token> <organization> <project> x");
    expect(output).toContain("top-level keys: <project>");
    expect(output).not.toMatch(/acme|fake-user/i);
  });

  it("fails when a tool returns an error, after trying the others", async () => {
    server.tools.set(SEARCH, { content: [{ type: "text", text: "no access to Acme_shop" }], isError: true });
    expect(await spike()).toBe(false);
    expect(server.calls).toHaveLength(2);
    expect(lines.at(-1)).toBe(`sonar-mcp: FAIL - ${SEARCH}: the tool returned an error`);
    expect(lines.join("\n")).not.toContain("Acme");
    expect(server.closed).toBe(true);
  });

  it("fails when the server has no issue search", async () => {
    server.tools.delete(SEARCH);
    expect(await spike()).toBe(false);
    expect(lines.at(-1)).toBe(`sonar-mcp: FAIL - the server has no tool ${SEARCH}`);
  });

  it("fails when the server refuses the token", async () => {
    server.status = 401;
    expect(await spike()).toBe(false);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^sonar-mcp: FAIL - .*401/);
  });

  it("says what is missing and sends nothing", async () => {
    expect(await spike(ARGS, "")).toBe(false);
    expect(await spike(["--organization", "acme"])).toBe(false);
    expect(await spike(["--unknown"])).toBe(false);
    const usage = expect.stringContaining("FAIL - usage: pnpm spike:sonar-mcp") as unknown;
    expect(lines).toEqual(["sonar-mcp: FAIL - SONAR_TOKEN is not set", usage, usage]);
    expect(server.requests).toEqual([]);
  });
});
