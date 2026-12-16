import { parseArgs } from "node:util";

export const COMMANDS = {
  init: { summary: "write nightaudit.yml, sonar-project.properties and a CI workflow", options: [] },
  run: { summary: "audit the queue; resumes automatically after a kill", options: ["hours"] },
  status: { summary: "show the queue, parked items and last heartbeat", options: [] },
  report: { summary: "rebuild report outputs", options: ["date"] },
  replay: { summary: "feed upstream commits onto main", options: ["count", "interval"] },
  drill: { summary: "pull-the-plug drill: kill mid-step, restart, check for duplicates", options: [] },
} as const satisfies Record<string, { summary: string; options: readonly string[] }>;

export type CommandName = keyof typeof COMMANDS;

export type ParsedCli =
  | { kind: "help" }
  | { kind: "version" }
  | { kind: "command"; name: CommandName; options: Record<string, string> }
  | { kind: "error"; message: string };

function isCommandName(value: string): value is CommandName {
  return Object.hasOwn(COMMANDS, value);
}

function parseCommand(name: CommandName, args: string[]): ParsedCli {
  const spec = Object.fromEntries(
    COMMANDS[name].options.map((option) => [option, { type: "string" as const }]),
  );
  try {
    const { values } = parseArgs({
      args,
      options: { ...spec, help: { type: "boolean", short: "h" } },
      strict: true,
      allowPositionals: false,
    });
    if (values.help === true) return { kind: "help" };
    const options: Record<string, string> = {};
    for (const [key, value] of Object.entries(values)) {
      if (typeof value === "string") options[key] = value;
    }
    return { kind: "command", name, options };
  } catch (error) {
    return { kind: "error", message: `${name}: ${error instanceof Error ? error.message : String(error)}` };
  }
}

/** Parses the arguments after `node <script>`. Never throws: bad input becomes an `error` result. */
export function parseCli(argv: readonly string[]): ParsedCli {
  const [first, ...rest] = argv;
  if (first === undefined || first === "--help" || first === "-h") return { kind: "help" };
  if (first === "--version" || first === "-v") return { kind: "version" };
  if (first.startsWith("-")) return { kind: "error", message: `Unknown option: ${first}` };
  if (!isCommandName(first)) return { kind: "error", message: `Unknown command: ${first}` };
  return parseCommand(first, rest);
}

export function helpText(): string {
  const commands = Object.entries(COMMANDS).map(([name, { summary, options }]) => {
    const usage = [name, ...options.map((option) => `[--${option} <value>]`)].join(" ");
    return `  ${usage.padEnd(46)}${summary}`;
  });
  return [
    "Usage: nightaudit <command> [options]",
    "",
    "Commands:",
    ...commands,
    "",
    "Options:",
    `  ${"-h, --help".padEnd(46)}show this help`,
    `  ${"-v, --version".padEnd(46)}print the version`,
  ].join("\n");
}
