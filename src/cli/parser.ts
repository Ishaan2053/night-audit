import { parseArgs } from "node:util";

interface CommandSpec {
  summary: string;
  /** Options that take a value. */
  options: readonly string[];
  /** Options without a value. */
  flags?: readonly string[];
  /** What the command can do, when its first argument says so. */
  actions?: readonly string[];
  /** The name of the one argument that the command can take. Not together with `actions`. */
  argument?: string;
}

export const COMMANDS = {
  init: { summary: "write nightaudit.yml, sonar-project.properties and a CI workflow", options: [] },
  run: { summary: "audit the queue; resumes automatically after a kill", options: ["hours", "since"], flags: ["fresh"] },
  status: { summary: "show the queue, parked items and last heartbeat", options: [] },
  doctor: {
    summary: "check the machine and the repository, and say how to fix each problem",
    options: ["hours"],
    flags: ["probe"],
  },
  retry: { summary: "put a parked commit, or all that the machine failed, back in the queue", options: [], flags: ["machine"], argument: "sha" },
  report: { summary: "rebuild report outputs", options: ["date"] },
  replay: {
    summary: "feed upstream commits onto main",
    options: ["upstream", "from", "count", "interval"],
    flags: ["once", "plan", "skip-unscoped"],
  },
  drill: {
    summary: "pull-the-plug drill: kill mid-step, restart, check for duplicates; --hostile: a cheating Tirion",
    options: ["repo"],
    flags: ["hostile"],
  },
  demo: { summary: "audit a small sample repository; needs no accounts", options: ["dir"], flags: ["open"] },
  schedule: {
    summary: "start a run every night from cron, which calls 'tick'",
    options: ["at", "hours"],
    actions: ["install", "remove", "status", "tick"],
  },
  workflow: { summary: "print the workflow of a batch as a Mermaid diagram; runs nothing", options: ["commits"], flags: ["diagram"] },
} as const satisfies Record<string, CommandSpec>;

export type CommandName = keyof typeof COMMANDS;

/** Given options by name: the value, or true for a flag. */
export type CliOptions = Readonly<Record<string, string | true>>;

export type ParsedCli =
  | { kind: "help" }
  | { kind: "version" }
  | { kind: "command"; name: CommandName; options: CliOptions; action?: string; argument?: string }
  | { kind: "error"; message: string };

function isCommandName(value: string): value is CommandName {
  return Object.hasOwn(COMMANDS, value);
}

/** What the arguments that are not options mean for a command. Throws when they do not fit. */
function readPositionals({ actions, argument }: CommandSpec, positionals: readonly string[]): { action?: string; argument?: string } {
  const [first, ...extra] = positionals;
  if (actions !== undefined) {
    if (first === undefined || extra.length > 0 || !actions.includes(first)) {
      throw new Error(`say one of ${actions.join(", ")}; got "${positionals.join(" ")}"`);
    }
    return { action: first };
  }
  if (extra.length > 0) throw new Error(`takes one ${argument ?? "argument"}; got "${positionals.join(" ")}"`);
  return first === undefined ? {} : { argument: first };
}

function parseCommand(name: CommandName, args: string[]): ParsedCli {
  const command: CommandSpec = COMMANDS[name];
  const { options: valued, flags = [], actions, argument } = command;
  const spec: Record<string, { type: "string" | "boolean" }> = {};
  for (const option of valued) spec[option] = { type: "string" };
  for (const flag of flags) spec[flag] = { type: "boolean" };
  try {
    const { values, positionals } = parseArgs({
      args,
      options: { ...spec, help: { type: "boolean", short: "h" } },
      strict: true,
      allowPositionals: actions !== undefined || argument !== undefined,
    });
    if (values.help === true) return { kind: "help" };
    const options: Record<string, string | true> = {};
    for (const [key, value] of Object.entries(values)) {
      if (typeof value === "string" || value) options[key] = value;
    }
    return { kind: "command", name, options, ...readPositionals(command, positionals) };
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
  const commands = Object.entries<CommandSpec>(COMMANDS).map(([name, { summary, options, flags = [], actions, argument }]) => {
    const values = options.map((option) => `[--${option} <value>]`);
    const action = actions === undefined ? [] : [`<${actions.join("|")}>`];
    const positional = argument === undefined ? [] : [`[<${argument}>]`];
    const usage = [name, ...action, ...positional, ...values, ...flags.map((flag) => `[--${flag}]`)].join(" ");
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
