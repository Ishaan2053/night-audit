import packageJson from "../../package.json" with { type: "json" };
import type { Env } from "../config/load.ts";
import { runInit } from "./init.ts";
import { EXIT_FAILED, EXIT_OK, EXIT_USAGE, type CliOutput } from "./output.ts";
import { helpText, parseCli } from "./parser.ts";
import { runReplay } from "./replay.ts";
import { runReport } from "./report.ts";

export interface CliContext {
  cwd: string;
  env: Env;
}

/** Runs the CLI and returns the process exit code. */
export async function main(argv: readonly string[], output: CliOutput, context?: CliContext): Promise<number> {
  const { cwd, env } = context ?? { cwd: process.cwd(), env: process.env };
  const parsed = parseCli(argv);
  switch (parsed.kind) {
    case "help":
      output.out(helpText());
      return EXIT_OK;
    case "version":
      output.out(packageJson.version);
      return EXIT_OK;
    case "error":
      output.err(parsed.message);
      output.err("Run 'nightaudit --help' for usage.");
      return EXIT_USAGE;
    case "command":
      if (parsed.name === "init") return runInit(cwd, env, output);
      if (parsed.name === "replay") return await runReplay(cwd, env, parsed.options, output);
      if (parsed.name === "report") return runReport(cwd, env, parsed.options, output);
      if (parsed.name === "run") {
        // Loaded only here: Omega is large and would slow down every other command.
        const { runRun } = await import("./run.ts");
        return await runRun(cwd, env, parsed.options, output);
      }
      // Stub: fails so that nothing mistakes an unbuilt command for a finished audit.
      output.err(`nightaudit ${parsed.name}: not implemented yet`);
      return EXIT_FAILED;
  }
}
