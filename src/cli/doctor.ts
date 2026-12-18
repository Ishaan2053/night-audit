import type { Env } from "../config/load.ts";
import { findingsExitCode, renderFindings, runChecks } from "../doctor/checks.ts";
import { localChecks, readDoctorConfig, secretValues, systemProbes, type LocalProbes } from "../doctor/local.ts";
import { createRedactor } from "../report/redact.ts";
import type { CliOutput } from "./output.ts";

/**
 * Checks the machine and the repository and says how to fix each problem. Writes nothing outside
 * its temporary directory. Exit 1 when a check fails, else 0.
 */
export async function runDoctor(cwd: string, env: Env, output: CliOutput, probes: LocalProbes = systemProbes): Promise<number> {
  const state = readDoctorConfig(cwd, env);
  const findings = await runChecks(localChecks(cwd, env, state, probes));
  const redact = createRedactor(secretValues(env, state.config));
  for (const line of renderFindings(findings)) output.out(redact(line));
  return findingsExitCode(findings);
}
