/**
 * Spike: does the MCP server of SonarQube Cloud answer our client? See docs/SPIKES.md.
 */
import { parseArgs } from "node:util";
import type { JsonObject } from "@future-agi/omega-core";
import { asArray, asRecord, asText } from "../src/adapters/json.ts";
import { createRedactor } from "../src/report/redact.ts";
import { sonarMcpClient, type SonarMcp } from "../src/sonar/mcp.ts";

const USAGE = "usage: pnpm spike:sonar-mcp --organization <key> --project <key> [--file <path>]";
const SEARCH = "search_sonar_issues_in_projects";
const MAX_TEXT_LENGTH = 500;
const MAX_REASON_LENGTH = 300;

export interface SpikeOptions {
  args: string[];
  token: string | undefined;
  log: (line: string) => void;
  /** For tests. */
  fetch?: typeof fetch;
}

interface Target {
  organization: string;
  project: string;
  file: string | undefined;
}

type Mask = (text: string) => string;

function readTarget(args: string[]): Target | undefined {
  const text = { type: "string" } as const;
  try {
    const { values } = parseArgs({ args, options: { organization: text, project: text, file: text } });
    const { organization, project, file } = values;
    return organization && project ? { organization, project, file } : undefined;
  } catch {
    return undefined;
  }
}

/** Replaces the token and both keys, in any case and also in URLs. */
function createMask(token: string, { organization, project }: Target): Mask {
  const names = new Map<string, string>();
  for (const [value, name] of [[organization, "<organization>"], [project, "<project>"], [token, "<token>"]] as const) {
    names.set(value.toLowerCase(), name);
    names.set(encodeURIComponent(value).toLowerCase(), name);
  }
  // The longest first: a project key often starts with the organization.
  const values = [...names.keys()].sort((a, b) => b.length - a.length);
  const pattern = new RegExp(values.map((value) => value.replace(/[^\w]/g, String.raw`\$&`)).join("|"), "gi");
  const redact = createRedactor([token]);
  return (text) => redact(text.replace(pattern, (found) => names.get(found.toLowerCase()) ?? "<hidden>"));
}

function plannedCalls({ project, file }: Target): [string, JsonObject][] {
  const calls: [string, JsonObject][] = [
    [SEARCH, { projectKeys: [project], pageSize: 1 }],
    ["show_rule", { key: "typescript:S1854" }],
  ];
  if (file === undefined) return calls;
  const key = `${project}:${file}`;
  return [...calls, ["get_file_coverage_details", { key }], ["get_duplications", { key }]];
}

/** Calls one tool and prints what it returned. Throws when the tool reports an error. */
async function tryTool(client: SonarMcp, [name, args]: [string, JsonObject], mask: Mask, log: SpikeOptions["log"]) {
  const { structuredContent, content, isError } = await client.callTool(name, args);
  const text = asArray(content).map((part) => asText(asRecord(part)["text"])).join("\n");
  const keys = Object.keys(asRecord(structuredContent)).join(", ");
  log(`${name}: structuredContent ${structuredContent === undefined ? "no" : "yes"}`);
  log(mask(`  top-level keys: ${keys || "none"}`));
  // Masked before it is cut, so that no part of a key is left at the end.
  log(`  text: ${mask(text).slice(0, MAX_TEXT_LENGTH)}`);
  if (isError === true) throw new Error("the tool returned an error");
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Returns the problems it found. One failing tool does not stop the others. */
async function tryServer(client: SonarMcp, target: Target, mask: Mask, log: SpikeOptions["log"]): Promise<string[]> {
  const names = (await client.listTools()).map(({ name }) => name);
  log(mask(`tools (${String(names.length)}): ${names.join(", ")}`));
  const problems = names.includes(SEARCH) ? [] : [`the server has no tool ${SEARCH}`];
  for (const call of plannedCalls(target)) {
    const [name] = call;
    if (!names.includes(name)) {
      log(`${name}: not offered by the server`);
      continue;
    }
    try {
      await tryTool(client, call, mask, log);
    } catch (error) {
      problems.push(`${name}: ${messageOf(error)}`);
    }
  }
  return problems;
}

async function findProblems({ args, token, log, fetch }: SpikeOptions): Promise<string[]> {
  const target = readTarget(args);
  if (target === undefined) return [USAGE];
  if (!token) return ["SONAR_TOKEN is not set"];
  const mask = createMask(token, target);
  let client: SonarMcp | undefined;
  try {
    client = sonarMcpClient({ token, organization: target.organization, ...(fetch !== undefined && { fetch }) });
    return (await tryServer(client, target, mask, log)).map(mask);
  } catch (error) {
    return [mask(messageOf(error))];
  } finally {
    await client?.close();
  }
}

/** Prints the findings and, as the last line, the result. Returns whether the spike passed. */
export async function runSpike(options: SpikeOptions): Promise<boolean> {
  const problems = await findProblems(options);
  const reason = problems.join("; ").replace(/\s+/g, " ").slice(0, MAX_REASON_LENGTH);
  options.log(problems.length === 0 ? "sonar-mcp: PASS" : `sonar-mcp: FAIL - ${reason}`);
  return problems.length === 0;
}

if (import.meta.main) {
  const passed = await runSpike({
    args: process.argv.slice(2),
    token: process.env["SONAR_TOKEN"],
    log: (line) => {
      console.log(line);
    },
  });
  process.exitCode = passed ? 0 : 1;
}
