import { readFileSync } from "node:fs";
import type { Env } from "../config/load.ts";
import { runDrillCommand } from "./drill.ts";
import { runInit } from "./init.ts";
import { EXIT_OK, EXIT_USAGE, type CliOutput } from "./output.ts";
import { helpText, parseCli, type ParsedCli } from "./parser.ts";
import { runReplay } from "./replay.ts";
import { runReport } from "./report.ts";
import { runRetry } from "./retry.ts";
import { runSchedule } from "./schedule.ts";
import { runStatus } from "./status.ts";

/** Read at run time: `package.json` is outside `src/`, the root of the build. `dist/` has the same depth. */
function packageVersion(): string {
  const manifest = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")) as { version: string };
  return manifest.version;
}

export interface CliContext {
  cwd: string;
  env: Env;
}

type Command = Extract<ParsedCli, { kind: "command" }>;

async function runCommand({ name, options, action, argument }: Command, output: CliOutput, { cwd, env }: CliContext): Promise<number> {
  switch (name) {
    case "init":
      return runInit(cwd, env, output);
    case "replay":
      return runReplay(cwd, env, options, output);
    case "report":
      return runReport(cwd, env, options, output);
    case "retry":
      return runRetry(cwd, { argument, options }, output);
    case "status":
      return runStatus(cwd, env, output);
    case "doctor": {
      // Loaded only here, as for `run`: its check of Tirion loads Omega.
      const { runDoctor } = await import("./doctor.ts");
      return runDoctor(cwd, env, output, {}, options);
    }
    case "drill":
      return runDrillCommand(cwd, env, options, output);
    case "schedule":
      return runSchedule(cwd, env, { action, options }, output);
    case "run": {
      // Loaded only here: Omega is large and would slow down every other command.
      const { runRun } = await import("./run.ts");
      return runRun(cwd, env, options, output);
    }
    case "workflow": {
      // Loaded only here, as for `run`: it loads Omega.
      const { runWorkflow } = await import("./workflow.ts");
      return runWorkflow(options, output);
    }
    case "demo": {
      // Loaded only here, as for `run`: it runs Omega.
      const { runDemo } = await import("./demo.ts");
      return runDemo(cwd, env, options, output);
    }
  }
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
      output.out(packageVersion());
      return EXIT_OK;
    case "error":
      output.err(parsed.message);
      output.err("Run 'nightaudit --help' for usage.");
      return EXIT_USAGE;
    case "command":
      return await runCommand(parsed, output, { cwd, env });
  }
}
