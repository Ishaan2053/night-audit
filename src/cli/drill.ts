import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { CONFIG_FILE, loadConfig, type Env } from "../config/load.ts";
import { renderChecks, type Check } from "../drill/checks.ts";
import { runDrill, type DrillTarget } from "../drill/drill.ts";
import { createFixture, FIXTURE_REPO, fixtureGh } from "../drill/fixture.ts";
import { runHostileDrill } from "../drill/hostile.ts";
import { ghCli } from "../git/github.ts";
import { EXIT_FAILED, EXIT_OK, EXIT_USAGE, type CliOutput } from "./output.ts";
import type { CliOptions } from "./parser.ts";

const FIXTURE_PROCESS = fileURLToPath(new URL("../drill/fixture-process.ts", import.meta.url));
const CLI = fileURLToPath(new URL("index.ts", import.meta.url));

const FIXER_MS = 3000;
const MINUTE_MS = 60_000;

type Common = Pick<DrillTarget, "stdio" | "log">;

function hasPassed(checks: readonly Check[]): boolean {
  return checks.every(({ passed }) => passed);
}

/** The drill on a repository made for it, with a fake GitHub. Its files are kept when the drill fails. */
async function drillFixture(common: Common): Promise<Check[]> {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), "nightaudit-drill-"));
  common.log(`fixture in ${dir}; GitHub, SonarQube and Tirion are fakes`);
  const clone = await createFixture(dir);
  const checks = await runDrill({
    ...common,
    dir: clone,
    repo: FIXTURE_REPO,
    gh: fixtureGh(dir),
    runArgs: [FIXTURE_PROCESS, dir, String(FIXER_MS)],
    killAfterMs: FIXER_MS / 3,
    timeoutMs: 2 * MINUTE_MS,
  });
  if (hasPassed(checks)) rmSync(dir, { recursive: true, force: true });
  return checks;
}

/** The drill on a real repository, with the real services and everything that a run does there. */
async function drillRepo(common: Common, dir: string, env: Env): Promise<Check[]> {
  const { config } = loadConfig(join(dir, CONFIG_FILE), env);
  common.log(`real run in ${dir}, on GitHub repository ${config.repo}`);
  return runDrill({ ...common, dir, repo: config.repo, gh: ghCli(), runArgs: [CLI, "run"], killAfterMs: 5000, timeoutMs: 180 * MINUTE_MS });
}

function chooseDrill(common: Common, cwd: string, env: Env, { repo, isHostile }: { repo: string | true | undefined; isHostile: boolean }): Promise<Check[]> {
  if (isHostile) return runHostileDrill(common.log);
  return typeof repo === "string" ? drillRepo(common, resolve(cwd, repo), env) : drillFixture(common);
}

export async function runDrillCommand(
  cwd: string,
  env: Env,
  options: CliOptions,
  output: CliOutput,
  stdio: DrillTarget["stdio"] = "inherit",
): Promise<number> {
  const repo = options["repo"];
  const isHostile = options["hostile"] === true;
  if (isHostile && repo !== undefined) {
    output.err("nightaudit drill: --hostile never touches a real repository, so it cannot be used with --repo");
    return EXIT_USAGE;
  }
  const common: Common = {
    stdio,
    log: (line) => {
      output.out(`drill: ${line}`);
    },
  };
  try {
    const checks = await chooseDrill(common, cwd, env, { repo, isHostile });
    output.out("");
    for (const line of renderChecks(checks)) output.out(line);
    return hasPassed(checks) ? EXIT_OK : EXIT_FAILED;
  } catch (error) {
    output.err(`nightaudit drill: ${error instanceof Error ? error.message : String(error)}`);
    return EXIT_FAILED;
  }
}
