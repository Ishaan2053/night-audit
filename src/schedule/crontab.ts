/** Marks the lines in the user's crontab that are ours. A comment for the shell, since cron has none after a command. */
const TAG = "# nightaudit";

/** Relative to the audited repository. */
export const SCHEDULE_LOG = ".nightaudit/schedule.log";

/** Secrets for scheduled runs, in the home directory. cron does not have the environment of a terminal. */
export const ENV_FILE = ".nightaudit.env";

const TICKS_PER_HOUR = 4;
/** Longer lines are cut or refused by cron. */
const MAX_LINE = 990;

export interface ClockTime {
  hour: number;
  minute: number;
}

export interface CronEntry {
  /** Absolute path of the audited repository. */
  repo: string;
  at: ClockTime;
  /** Absolute paths of Node and of the CLI's entry file. */
  node: string;
  cli: string;
}

function quote(text: string): string {
  return `'${text.replaceAll("'", String.raw`'\''`)}'`;
}

/** cron turns a bare `%` into a line break, even between quotes. */
function escapePercent(command: string): string {
  return command.replaceAll("%", String.raw`\%`);
}

/** How the command of a repository's entry starts. This is how the entry is found again. */
function commandStart(repo: string): string {
  return escapePercent(`cd ${quote(repo)} && `);
}

/** Every 15 minutes, with one tick exactly at the start time. */
function tickMinutes(minute: number): string {
  const step = 60 / TICKS_PER_HOUR;
  return Array.from({ length: TICKS_PER_HOUR }, (_, index) => (minute % step) + index * step).join(",");
}

/** The crontab line that starts a tick. The ticks after the first continue a night that was interrupted. */
export function cronLine({ repo, at, node, cli }: CronEntry): string {
  if (/[\n\r]/.test(repo + node + cli)) throw new Error("a path with a line break cannot be used in a crontab");
  const loadEnv = `set -a; [ ! -f ~/${ENV_FILE} ] || . ~/${ENV_FILE}; set +a`;
  // Node 22 warns about node:sqlite at every start.
  const tick = `${quote(node)} --disable-warning=ExperimentalWarning ${quote(cli)} schedule tick`;
  const command = `{ ${loadEnv}; ${tick}; } >> ${SCHEDULE_LOG} 2>&1`;
  const line = `${tickMinutes(at.minute)} * * * * ${commandStart(repo)}${escapePercent(command)} ${TAG}`;
  if (Buffer.byteLength(line) > MAX_LINE) throw new Error("the paths of the repository, Node and Night Audit are too long for a crontab line");
  return line;
}

function isEntryOf(repo: string): (line: string) => boolean {
  const start = ` * * * * ${commandStart(repo)}`;
  return (line) => !line.startsWith("#") && line.endsWith(` ${TAG}`) && line.includes(start);
}

export function findEntry(crontab: string, repo: string): string | undefined {
  return crontab.split("\n").find(isEntryOf(repo));
}

/** The crontab without the entry of this repository. All other lines stay as they are. */
export function withoutEntry(crontab: string, repo: string): string {
  const isEntry = isEntryOf(repo);
  return crontab
    .split("\n")
    .filter((line) => !isEntry(line))
    .join("\n");
}

/** The crontab with this entry at its end, in place of an earlier one for the same repository. */
export function withEntry(crontab: string, entry: CronEntry): string {
  const others = withoutEntry(crontab, entry.repo);
  const separator = others === "" || others.endsWith("\n") ? "" : "\n";
  return `${others}${separator}${cronLine(entry)}\n`;
}
