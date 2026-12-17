import { asRecord, asText, type JsonRecord } from "../../src/adapters/json.ts";

interface McpRequest {
  url: string;
  method: string;
  headers: Headers;
  body: JsonRecord;
}

/** An MCP server behind a fake `fetch`. Nothing goes over the network. */
export class FakeMcp {
  readonly requests: McpRequest[] = [];
  /** Results of `tools/call` by tool name. These are also the tools in the list. */
  readonly tools = new Map<string, JsonRecord>();
  /** Answers every request with this status. */
  status = 200;

  readonly fetch: typeof fetch = (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    const body = typeof init?.body === "string" ? asRecord(JSON.parse(init.body)) : {};
    this.requests.push({ url, method: init?.method ?? "GET", headers: new Headers(init?.headers), body });
    return Promise.resolve(this.#answer(body));
  };

  /** The parameters of each `tools/call`. */
  get calls(): JsonRecord[] {
    return this.requests.filter(({ body }) => body["method"] === "tools/call").map(({ body }) => asRecord(body["params"]));
  }

  /** Whether the session was ended. */
  get closed(): boolean {
    return this.requests.at(-1)?.method === "DELETE";
  }

  #answer({ id, method, params }: JsonRecord): Response {
    if (this.status !== 200) return new Response("refused", { status: this.status });
    if (id === undefined) return new Response(null, { status: 202 });
    const result = this.#result(asText(method), asText(asRecord(params)["name"]));
    return Response.json({ jsonrpc: "2.0", id, result }, { headers: { "mcp-session-id": "session-1" } });
  }

  #result(method: string, tool: string): unknown {
    if (method === "initialize") {
      return { protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "fake", version: "1" } };
    }
    if (method === "tools/list") {
      return { tools: [...this.tools.keys()].map((name) => ({ name, inputSchema: { type: "object" } })) };
    }
    return this.tools.get(tool);
  }
}
