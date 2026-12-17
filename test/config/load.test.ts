import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadConfig } from "../../src/config/load.ts";
import { ConfigError } from "../../src/config/schema.ts";

const MINIMAL = "repo: acme/shop\nsonar: { organization: acme, projectKey: acme_shop }\n";

describe("loadConfig", () => {
  let dir: string;
  let path: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "nightaudit-config-"));
    path = join(dir, "nightaudit.yml");
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("reads secrets from the environment by name", () => {
    writeFileSync(path, `${MINIMAL}report: { slackWebhookEnv: MY_HOOK }\n`);
    const env = { GITHUB_TOKEN: "gh", SONAR_TOKEN: "sq", MY_HOOK: "hook", FI_API_KEY: "fi", FI_SECRET_KEY: "fs" };
    const { config, secrets } = loadConfig(path, env);
    expect(config.repo).toBe("acme/shop");
    expect(secrets).toEqual({
      githubToken: "gh",
      sonarToken: "sq",
      slackWebhook: "hook",
      futureAgiKey: "fi",
      futureAgiSecret: "fs",
    });
    expect(JSON.stringify(config)).not.toContain('"hook"');
  });

  it("accepts the configuration of this repository", () => {
    const { config } = loadConfig(fileURLToPath(new URL("../../nightaudit.yml", import.meta.url)), {});
    expect(config.repo).toBe("Ishaan2053/night-audit");
    expect(config.budgets).toMatchObject({ minutesPerCommit: 60, mutantsPerCommit: 30 });
  });

  it("leaves unset and blank secrets undefined", () => {
    writeFileSync(path, MINIMAL);
    expect(loadConfig(path, { SONAR_TOKEN: " " }).secrets).toEqual({
      githubToken: undefined,
      sonarToken: undefined,
      slackWebhook: undefined,
      futureAgiKey: undefined,
      futureAgiSecret: undefined,
    });
  });

  it.each([
    ["broken YAML", "repo: [acme", /Invalid nightaudit\.yml:\n .*line 1/],
    ["a duplicate key", `${MINIMAL}repo: acme/other\n`, /unique/],
    ["an unknown alias", "repo: *nope\n", /nope/],
    ["an empty file", "", /repo: is required/],
  ])("rejects %s", (_label, contents, message) => {
    writeFileSync(path, contents);
    expect(() => loadConfig(path, {})).toThrow(ConfigError);
    expect(() => loadConfig(path, {})).toThrow(message);
  });

  it("points to init when the file is missing", () => {
    expect(() => loadConfig(path, {})).toThrow("run 'nightaudit init'");
  });

  it("reports a path that cannot be read", () => {
    expect(() => loadConfig(dir, {})).toThrow(/EISDIR/);
  });
});
