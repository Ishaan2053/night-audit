import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { parseDocument } from "yaml";
import { ConfigError, parseConfig, type NightAuditConfig } from "./schema.ts";

export const CONFIG_FILE = "nightaudit.yml";

export type Env = Readonly<Record<string, string | undefined>>;

/** Values read from the environment. Never log, store or report them. */
export interface Secrets {
  githubToken: string | undefined;
  sonarToken: string | undefined;
  slackWebhook: string | undefined;
  futureAgiKey: string | undefined;
  futureAgiSecret: string | undefined;
}

export interface LoadedConfig {
  config: NightAuditConfig;
  secrets: Secrets;
}

function firstLine(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.split("\n", 1)[0] ?? message;
}

function parseYaml(text: string, source: string): unknown {
  const document = parseDocument(text);
  // Only the first line: the rest of a YAML error quotes the file.
  const reasons = document.errors.map((error) => ({ path: "", reason: firstLine(error) }));
  if (reasons.length > 0) throw new ConfigError(source, reasons);
  try {
    return document.toJS();
  } catch (error) {
    throw new ConfigError(source, [{ path: "", reason: firstLine(error) }]);
  }
}

function readConfigFile(path: string, source: string): string {
  try {
    return readFileSync(path, "utf8");
  } catch (error) {
    const missing = error instanceof Error && "code" in error && error.code === "ENOENT";
    const reason = missing ? "file not found; run 'nightaudit init' to create it" : firstLine(error);
    throw new ConfigError(source, [{ path: "", reason }]);
  }
}

/** Unset and blank variables are both undefined; the code that needs a secret reports it missing. */
export function resolveSecrets(config: NightAuditConfig, env: Env): Secrets {
  const read = (name: string): string | undefined => env[name]?.trim() || undefined;
  return {
    githubToken: read("GITHUB_TOKEN"),
    sonarToken: read("SONAR_TOKEN"),
    slackWebhook: read(config.report.slackWebhookEnv),
    futureAgiKey: read("FI_API_KEY"),
    futureAgiSecret: read("FI_SECRET_KEY"),
  };
}

/** Reads and validates a config file. Throws a `ConfigError` for anything wrong with it. */
export function loadConfig(path: string, env: Env): LoadedConfig {
  const source = basename(path);
  const config = parseConfig(parseYaml(readConfigFile(path, source), source), source);
  return { config, secrets: resolveSecrets(config, env) };
}
