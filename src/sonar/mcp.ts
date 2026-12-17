import { McpHttpClient } from "@future-agi/omega-core";
import { usableToken } from "./api.ts";

const URL = "https://api.sonarcloud.io/mcp";
const TOOLSETS = "issues,coverage,duplications,measures,quality-gates,rules";

/** The MCP server of SonarQube Cloud. It connects on the first request. */
export type SonarMcp = Pick<McpHttpClient, "listTools" | "callTool" | "close">;

export interface SonarMcpOptions {
  /** The value of `SONAR_TOKEN`. The server asks for a user token. */
  token: string;
  organization: string;
  /** Limit for each request. */
  timeoutMs?: number;
  /** For tests. */
  fetch?: typeof fetch;
}

/** Read-only access to the MCP server. Errors never contain the token. */
export function sonarMcpClient({ token, organization, timeoutMs = 30_000, fetch }: SonarMcpOptions): SonarMcp {
  const headers = {
    SONARQUBE_ORG: organization,
    SONARQUBE_READ_ONLY: "true",
    SONARQUBE_TOOLSETS: TOOLSETS,
  };
  return new McpHttpClient({
    url: URL,
    authToken: usableToken(token),
    headers,
    nonSecretHeaders: Object.keys(headers),
    requestTimeoutMs: timeoutMs,
    ...(fetch !== undefined && { fetch }),
  });
}
