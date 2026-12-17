import { beforeEach, describe, expect, it } from "vitest";
import { sonarMcpClient } from "../../src/sonar/mcp.ts";
import { FakeMcp } from "./fake-mcp.ts";

const TOKEN = "fake-user-token";

let server: FakeMcp;
beforeEach(() => {
  server = new FakeMcp();
});

const client = (token = TOKEN) => sonarMcpClient({ token, organization: "acme", fetch: server.fetch });

async function failure(work: Promise<unknown>): Promise<string> {
  const error = await work.then(
    () => undefined,
    (reason: unknown) => reason,
  );
  if (!(error instanceof Error)) throw new Error("expected an error");
  return `${String(error)} ${String(error.stack)} ${String(error.cause)}`;
}

describe("sonarMcpClient", () => {
  it("sends the token and the three settings with every request", async () => {
    await client().listTools();
    expect(server.requests.length).toBeGreaterThan(1);
    for (const { url, headers } of server.requests) {
      expect(url).toBe("https://api.sonarcloud.io/mcp");
      expect(headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
      expect(headers.get("SONARQUBE_ORG")).toBe("acme");
      expect(headers.get("SONARQUBE_READ_ONLY")).toBe("true");
      expect(headers.get("SONARQUBE_TOOLSETS")).toBe("issues,coverage,duplications,measures,quality-gates,rules");
    }
  });

  it("lists and calls tools, and ends the session", async () => {
    const result = { content: [{ type: "text", text: "Unused assignments" }], structuredContent: { name: "S1854" } };
    server.tools.set("show_rule", result);
    const mcp = client();
    expect(await mcp.listTools()).toMatchObject([{ name: "show_rule" }]);
    const { signal } = new AbortController();
    expect(await mcp.callTool("show_rule", { key: "typescript:S1854" }, { signal })).toEqual(result);
    expect(server.calls).toMatchObject([{ name: "show_rule", arguments: { key: "typescript:S1854" } }]);
    await mcp.close();
    expect(server.closed).toBe(true);
  });

  it("rejects on a 401 without naming the token", async () => {
    server.status = 401;
    const message = await failure(client().listTools());
    expect(message).toContain("401");
    expect(message).not.toContain(TOKEN);
  });

  it("gives up when the server does not answer in time", async () => {
    const fetch = () => new Promise<Response>(() => undefined);
    const mcp = sonarMcpClient({ token: TOKEN, organization: "acme", timeoutMs: 20, fetch });
    expect(await failure(mcp.listTools())).toContain("timed out");
  });

  it("refuses a token that is no valid header without repeating it", () => {
    expect(() => client("fake\ntoken")).toThrow(/^SONAR_TOKEN contains characters that no token has$/);
  });
});
