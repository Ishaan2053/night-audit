import type { Env } from "../config/load.ts";
import { findingsExitCode, renderFindings, runChecks, type Check } from "../doctor/checks.ts";
import { localChecks, readDoctorConfig, secretValues, systemProbes, type ConfigState, type LocalProbes } from "../doctor/local.ts";
import { remoteChecks, systemRemote, type RemoteFactory } from "../doctor/remote.ts";
import { supplyCheck } from "../doctor/supply.ts";
import { systemTirion, tirionCheck } from "../doctor/tirion.ts";
import { createRedactor } from "../report/redact.ts";
import { parseHours } from "./hours.ts";
import { EXIT_USAGE, type CliOutput } from "./output.ts";
import type { CliOptions } from "./parser.ts";

/** What doctor looks at, so that tests can fake it. */
export interface DoctorDeps {
  probes?: LocalProbes;
  remote?: RemoteFactory;
  /** Absolute path of Tirion; undefined leaves the Tirion check out. */
  tirion?: () => string | undefined;
}

export interface DoctorOptions {
  probe: boolean;
  hours: number | undefined;
}

/** Reads the options of `nightaudit doctor`. Throws when they make no sense. */
export function parseDoctorOptions(options: CliOptions): DoctorOptions {
  return { probe: options["probe"] === true, hours: parseHours(options["hours"]) };
}

function extraChecks(cwd: string, env: Env, state: ConfigState, tirion: string | undefined, options: DoctorOptions): Check[] {
  const supply = state.config === undefined ? undefined : supplyCheck({ cwd, config: state.config, hours: options.hours });
  return [
    ...(tirion === undefined ? [] : [tirionCheck({ executable: tirion, cwd, env, probe: options.probe })]),
    ...(supply === undefined ? [] : [supply]),
  ];
}

/**
 * Checks the machine and the repository and says how to fix each problem. Writes nothing outside
 * its temporary directory. Exit 1 when a check fails, else 0; 2 for a wrong option. The remote checks
 * of GitHub and SonarQube only read, and need a valid config; `remote` returning undefined leaves them
 * out. Tirion is asked about its provider, and a demo fork's replay supply is planned.
 */
export async function runDoctor(cwd: string, env: Env, output: CliOutput, deps: DoctorDeps = {}, options: CliOptions = {}): Promise<number> {
  let parsed: DoctorOptions;
  try {
    parsed = parseDoctorOptions(options);
  } catch (error) {
    output.err(`nightaudit doctor: ${error instanceof Error ? error.message : String(error)}`);
    return EXIT_USAGE;
  }
  const { probes = systemProbes, remote = systemRemote, tirion = systemTirion } = deps;
  const state = readDoctorConfig(cwd, env);
  const remoteDeps = state.config === undefined ? undefined : remote(cwd, env);
  const remoteList = state.config === undefined || remoteDeps === undefined ? [] : remoteChecks(state.config, remoteDeps);
  const checks = [...localChecks(cwd, env, state, probes, parsed.hours), ...remoteList, ...extraChecks(cwd, env, state, tirion(), parsed)];
  const findings = await runChecks(checks);
  const redact = createRedactor(secretValues(env, state.config));
  for (const line of renderFindings(findings)) output.out(redact(line));
  return findingsExitCode(findings);
}
