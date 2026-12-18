import type { Env } from "../config/load.ts";
import { findingsExitCode, renderFindings, runChecks } from "../doctor/checks.ts";
import { localChecks, readDoctorConfig, secretValues, systemProbes, type LocalProbes } from "../doctor/local.ts";
import { remoteChecks, systemRemote, type RemoteFactory } from "../doctor/remote.ts";
import { createRedactor } from "../report/redact.ts";
import type { CliOutput } from "./output.ts";

/**
 * Checks the machine and the repository and says how to fix each problem. Writes nothing outside
 * its temporary directory. Exit 1 when a check fails, else 0. The remote checks of GitHub and SonarQube
 * only read, and need a valid config; `remote` returning undefined leaves them out.
 */
export async function runDoctor(
  cwd: string,
  env: Env,
  output: CliOutput,
  probes: LocalProbes = systemProbes,
  remote: RemoteFactory = systemRemote,
): Promise<number> {
  const state = readDoctorConfig(cwd, env);
  const deps = state.config === undefined ? undefined : remote(cwd, env);
  const remoteList = state.config === undefined || deps === undefined ? [] : remoteChecks(state.config, deps);
  const findings = await runChecks([...localChecks(cwd, env, state, probes), ...remoteList]);
  const redact = createRedactor(secretValues(env, state.config));
  for (const line of renderFindings(findings)) output.out(redact(line));
  return findingsExitCode(findings);
}
