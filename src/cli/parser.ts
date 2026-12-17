import { parseArgs } from "node:util";

interface CommandSpec {
  summary: string;
  /** Options that take a value. */
  options: readonly string[];
  /** Options without a value. */
  flags?: readonly string[];
  /** What the command can do, when its first argument says so. */
  actions?: readonly string[];
}

export const COMMANDS = {
  init: { summary: "write nightaudit.yml, sonar-project.properties and a CI workflow", options: [] },
  run: { summary: "audit the queue; resumes automatically after a kill", options: ["hours"] },
  status: { summary: "show the queue, parked items and last heartbeat", options: [] },
  report: { summary: "rebuild report outputs", options: ["date"] },
  replay: {
    summary: "feed upstream commits onto main",
    options: ["upstream", "from", "count", "interval"],
    flags: ["once"],
  },
  drill: { summary: "pull-the-plug drill: kill mid-step, restart, check for duplicates", options: ["repo"] },
  schedule: {
    summary: "start a run every night from cron, which calls 'tick'",
    options: ["at", "hours"],
    actions: ["install", "remove", "status", "tick"],
  },
} as const satisfies Record<string, CommandSpec>;

export type CommandName = keyof typeof COMMANDS;

/** Given options by name: the value, or true for a flag. */
export type CliOptions = Readonly<Record<string, string | true>>;

export type ParsedCli =
  | { kind: "help" }
  | { kind: "version" }
  | { kind: "command"; name: CommandName; options: CliOptions; action?: string }
  | { kind: "error"; message: string };

function isCommandName(value: string): value is CommandName {
  return Object.hasOwn(COMMANDS, value);
}

function parseCommand(name: CommandName, args: string[]): ParsedCli {
  const { options: valued, flags = [], actions }: CommandSpec = COMMANDS[name];
  const spec: Record<string, { type: "string" | "boolean" }> = {};
  for (const option of valued) spec[option] = { type: "string" };
  for (const flag of flags) spec[flag] = { type: "boolean" };
  try {
    const { values, positionals } = parseArgs({
      args,
      options: { ...spec, help: { type: "boolean", short: "h" } },
      strict: true,
      allowPositionals: actions !== undefined,
    });
    if (values.help === true) return { kind: "help" };
    const options: Record<string, string | true> = {};
    for (const [key, value] of Object.entries(values)) {
      if (typeof value === "string" || value) options[key] = value;
    }
    if (actions === undefined) return { kind: "command", name, options };
    const [action = "", ...extra] = positionals;
    if (extra.length > 0 || !actions.includes(action)) throw new Error(`say one of ${actions.join(", ")}; got "${positionals.join(" ")}"`);
    return { kind: "command", name, options, action };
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
  const commands = Object.entries<CommandSpec>(COMMANDS).map(([name, { summary, options, flags = [], actions }]) => {
    const values = options.map((option) => `[--${option} <value>]`);
    const action = actions === undefined ? [] : [`<${actions.join("|")}>`];
    const usage = [name, ...action, ...values, ...flags.map((flag) => `[--${flag}]`)].join(" ");
    // A long usage has the summary on its own line.
    return usage.length < 46 ? `  ${usage.padEnd(46)}${summary}` : `  ${usage}\n${" ".repeat(48)}${summary}`;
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
