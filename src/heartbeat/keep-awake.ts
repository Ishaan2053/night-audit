import { spawn } from "node:child_process";
import { accessSync, constants, readFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";

/** How the machine is kept awake; `none` when nothing could. */
export type AwakeMethod = "windows" | "caffeinate" | "systemd-inhibit" | "none";

/** What the heartbeat records: also `off` when `keepAwake` is false. */
export type AwakeState = AwakeMethod | "off";

export interface KeepAwake {
  method: AwakeMethod;
  /** Why it is `none`. */
  reason?: string;
  /** Ends the child. Never throws. */
  stop: () => void;
}

/** The part of a child process that is used here. */
export interface AwakeChild {
  pid?: number | undefined;
  kill: () => boolean;
  unref: () => void;
  on: (event: "error", listener: (error: Error) => void) => unknown;
}

export interface AwakeSpawnOptions {
  detached: false;
  stdio: "ignore";
  /** Milliseconds, after which Node kills the child. */
  timeout: number;
}

/** Everything that looks at the machine or starts a program, so that tests can fake it. */
export interface KeepAwakeProbes {
  /** The text of a file; undefined when it is missing or cannot be read. */
  readText: (path: string) => string | undefined;
  /** Absolute path of a program; undefined when it is missing. */
  findProgram: (name: string) => string | undefined;
  spawn: (file: string, args: readonly string[], options: AwakeSpawnOptions) => AwakeChild;
  /** Of the run, which `caffeinate` waits for. */
  pid: number;
  now: () => Date;
}

export interface KeepAwakeOptions {
  /** The planned end of the run. */
  until: Date;
  platform?: NodeJS.Platform;
  probes?: KeepAwakeProbes;
}

const OSRELEASE = "/proc/sys/kernel/osrelease";
const MINUTE_MS = 60_000;
/** The PowerShell loop ends by itself this long after the planned end, also after a `kill -9` of the run. */
const WINDOWS_GRACE_MS = 10 * MINUTE_MS;
/** Node kills a child this long after the planned end, should nothing else have ended it. */
const CHILD_GRACE_MS = 15 * MINUTE_MS;
const NO_TOOL = "no tool found";

/** Where these programs live, before the absolute directories of PATH. */
const KNOWN_DIRS = ["/usr/bin", "/bin", "/usr/local/bin", "/mnt/c/Windows/System32/WindowsPowerShell/v1.0"];

function isExecutable(path: string): boolean {
  try {
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** Relative PATH entries, such as `.` or `node_modules/.bin`, are skipped: they can point into the audited repository. */
export function programFinder(path: string | undefined): (name: string) => string | undefined {
  const dirs = [...KNOWN_DIRS, ...(path ?? "").split(":").filter((dir) => dir !== "" && isAbsolute(dir))];
  return (name) => dirs.map((dir) => join(dir, name)).find(isExecutable);
}

/** The machine itself. `path` is the PATH of the run. */
export function systemAwakeProbes(path: string | undefined, now: () => Date = () => new Date()): KeepAwakeProbes {
  return {
    readText: (file) => {
      try {
        return readFileSync(file, "utf8");
      } catch {
        return undefined;
      }
    },
    findProgram: programFinder(path),
    spawn: (file, args, options) => spawn(file, [...args], options),
    pid: process.pid,
    now,
  };
}

/**
 * Calls `SetThreadExecutionState(ES_SYSTEM_REQUIRED)` every 30 s until the deadline, which resets the idle
 * timer of Windows. The deadline is a Unix time in milliseconds, so that no date has to be parsed.
 */
export function windowsScript(deadline: Date): string {
  return [
    `$signature = '[DllImport("kernel32.dll")] public static extern uint SetThreadExecutionState(uint esFlags);'`,
    "$kernel = Add-Type -MemberDefinition $signature -Name NightAuditAwake -Namespace NightAudit -PassThru",
    `$deadline = [DateTimeOffset]::FromUnixTimeMilliseconds(${String(deadline.getTime())}).UtcDateTime`,
    "while ([DateTime]::UtcNow -lt $deadline) { [void]$kernel::SetThreadExecutionState(1); Start-Sleep -Seconds 30 }",
  ].join("; ");
}

interface Command {
  method: Exclude<AwakeMethod, "none">;
  file: string;
  args: string[];
}

function isWsl(probes: KeepAwakeProbes): boolean {
  return /microsoft/i.test(probes.readText(OSRELEASE) ?? "");
}

function secondsUntil(until: Date, now: Date): number {
  return Math.max(1, Math.ceil((until.getTime() - now.getTime()) / 1000));
}

/** The command for this machine, or undefined when it has none. */
export function chooseCommand(until: Date, platform: NodeJS.Platform, probes: KeepAwakeProbes): Command | undefined {
  if (platform === "darwin") {
    const file = probes.findProgram("caffeinate");
    return file === undefined ? undefined : { method: "caffeinate", file, args: ["-i", "-w", String(probes.pid)] };
  }
  if (platform !== "linux") return undefined;
  const powershell = isWsl(probes) ? probes.findProgram("powershell.exe") : undefined;
  if (powershell !== undefined) {
    const script = windowsScript(new Date(until.getTime() + WINDOWS_GRACE_MS));
    return { method: "windows", file: powershell, args: ["-NoProfile", "-NonInteractive", "-Command", script] };
  }
  const inhibit = probes.findProgram("systemd-inhibit");
  if (inhibit === undefined) return undefined;
  const seconds = String(secondsUntil(until, probes.now()));
  const args = ["--what=sleep:idle", "--why=Night Audit run", "--mode=block", "sleep", seconds];
  return { method: "systemd-inhibit", file: inhibit, args };
}

function none(reason: string): KeepAwake {
  return { method: "none", reason, stop: () => undefined };
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Keeps the machine from sleeping until `until`. Never throws: the run is worth more than staying awake. */
export function startKeepAwake({ until, platform = process.platform, probes = systemAwakeProbes(process.env["PATH"]) }: KeepAwakeOptions): KeepAwake {
  try {
    const command = chooseCommand(until, platform, probes);
    if (command === undefined) return none(NO_TOOL);
    const timeout = Math.max(MINUTE_MS, until.getTime() - probes.now().getTime() + CHILD_GRACE_MS);
    const child = probes.spawn(command.file, command.args, { detached: false, stdio: "ignore", timeout });
    // An error after the start must not end the run.
    child.on("error", () => undefined);
    // Node sets no pid when the program could not be started.
    if (child.pid === undefined) return none(`could not start ${command.file}`);
    // The run ends without waiting for it; `stop` ends it.
    child.unref();
    const stop = (): void => {
      try {
        child.kill();
      } catch {
        // Already gone.
      }
    };
    return { method: command.method, stop };
  } catch (error) {
    return none(message(error));
  }
}
