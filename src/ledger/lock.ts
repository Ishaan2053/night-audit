import { readFileSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

const SQLITE_BUSY = 5;

/** Another process, or another open ledger in this one, holds the lock. */
export class LedgerLockedError extends Error {
  override readonly name = "LedgerLockedError";

  constructor(path: string, pid: string | undefined) {
    const holder = pid === undefined ? "Another Night Audit process" : `Another Night Audit process (pid ${pid})`;
    super(`${holder} is using the ledger ${path}. Wait for it to finish or stop it, then try again.`);
  }
}

function readPid(path: string): string | undefined {
  try {
    return /^\d+$/.exec(readFileSync(path, "utf8").trim())?.[0];
  } catch {
    return undefined;
  }
}

function isBusy(error: unknown): boolean {
  return error instanceof Error && "errcode" in error && error.errcode === SQLITE_BUSY;
}

/**
 * Takes the lock for the ledger at `path` without waiting and returns its release function.
 *
 * Node has no file lock API, so this holds an exclusive transaction on an empty SQLite
 * database. The operating system drops that lock when the process dies, even on `kill -9`,
 * so there is never a stale lock to detect. The pid file only serves the error message.
 */
export function acquireLock(path: string): () => void {
  const pidPath = `${path}.pid`;
  const database = new DatabaseSync(`${path}.lock`);
  try {
    database.exec("BEGIN EXCLUSIVE");
    writeFileSync(pidPath, `${String(process.pid)}\n`);
  } catch (error) {
    database.close();
    throw isBusy(error) ? new LedgerLockedError(path, readPid(pidPath)) : error;
  }
  return () => {
    if (database.isOpen) database.close();
  };
}
