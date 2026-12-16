import packageJson from "../../package.json" with { type: "json" };
import { helpText, parseCli } from "./parser.ts";

export interface CliOutput {
  out: (line: string) => void;
  err: (line: string) => void;
}

export const EXIT_OK = 0;
export const EXIT_FAILED = 1;
export const EXIT_USAGE = 2;

/** Runs the CLI and returns the process exit code. */
export function main(argv: readonly string[], output: CliOutput): number {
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
      // Stub: fails so that nothing mistakes an unbuilt command for a finished audit.
      output.err(`nightaudit ${parsed.name}: not implemented yet`);
      return EXIT_FAILED;
  }
}
