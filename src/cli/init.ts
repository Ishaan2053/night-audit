import type { Env } from "../config/load.ts";
import { initRepo } from "../init/init.ts";
import { EXIT_FAILED, EXIT_OK, type CliOutput } from "./output.ts";

export function runInit(cwd: string, env: Env, output: CliOutput): number {
  try {
    const { project, written, skipped, notes } = initRepo(cwd, env);
    output.out(`Detected ${project.language} with ${project.testRunner}`);
    for (const path of written) output.out(`wrote    ${path}`);
    for (const { path, reason } of skipped) output.out(`skipped  ${path} (${reason})`);
    for (const note of notes) output.out(`note     ${note}`);
    return EXIT_OK;
  } catch (error) {
    output.err(`nightaudit init: ${error instanceof Error ? error.message : String(error)}`);
    return EXIT_FAILED;
  }
}
