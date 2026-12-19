import { batchDiagram } from "../pipeline/workflow.ts";
import { EXIT_OK, EXIT_USAGE, type CliOutput } from "./output.ts";
import type { CliOptions } from "./parser.ts";

const DEFAULT_COMMITS = 2;
const MAX_COMMITS = 10;

/** Reads `--commits`. Throws when it makes no sense. */
export function parseCommits(given: string | true | undefined): number {
  if (given === undefined) return DEFAULT_COMMITS;
  const commits = typeof given === "string" && /^\d{1,2}$/.test(given) ? Number(given) : 0;
  if (commits >= 1 && commits <= MAX_COMMITS) return commits;
  throw new Error(`--commits must be a whole number from 1 to ${String(MAX_COMMITS)}; got "${String(given)}"`);
}

/** `nightaudit workflow --diagram`: the workflow of a batch as Mermaid text. Runs nothing. */
export function runWorkflow(options: CliOptions, output: CliOutput): number {
  if (options["diagram"] !== true) {
    output.err("nightaudit workflow: say --diagram");
    return EXIT_USAGE;
  }
  try {
    output.out(batchDiagram(parseCommits(options["commits"])));
    return EXIT_OK;
  } catch (error) {
    output.err(`nightaudit workflow: ${error instanceof Error ? error.message : String(error)}`);
    return EXIT_USAGE;
  }
}
