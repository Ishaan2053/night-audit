import { readFileSync } from "node:fs";
import { CommandError, runCommand } from "../git/command.ts";
import { findCrontab } from "../git/executable.ts";

const TIMEOUT_MS = 30_000;
/** Written by the cron service of Debian, Ubuntu, Fedora and others. */
const PID_FILES = ["/run/crond.pid", "/var/run/crond.pid", "/run/cron.pid"];

/** The crontab of the user. */
export interface Crontab {
  read(): Promise<string>;
  write(text: string): Promise<void>;
}

export function userCrontab(file = findCrontab()): Crontab {
  const options = { label: "crontab", timeoutMs: TIMEOUT_MS, env: { LC_ALL: "C" } };
  return {
    read: async () => {
      try {
        return await runCommand(file, ["-l"], options);
      } catch (error) {
        // Any other failure must not count as empty: the next write would delete the user's entries.
        if (error instanceof CommandError && /^(?:crontab: )?no crontab for /m.test(error.stderr)) return "";
        throw error;
      }
    },
    write: async (text) => {
      await runCommand(file, ["-"], { ...options, input: text });
    },
  };
}

/** The process id of the cron service, or undefined when there is no sign of one. */
export function cronServicePid(isAlive: (pid: number) => boolean, files: readonly string[] = PID_FILES): number | undefined {
  for (const file of files) {
    try {
      const pid = Number(readFileSync(file, "utf8").trim());
      if (Number.isInteger(pid) && pid > 0 && isAlive(pid)) return pid;
    } catch {
      // Not this one.
    }
  }
  return undefined;
}
