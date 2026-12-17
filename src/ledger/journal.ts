import { closeSync, existsSync, fsyncSync, ftruncateSync, openSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { parseEntry, type LedgerEntry } from "./entries.ts";

const NEWLINE = 0x0a;

interface JournalContents {
  entries: LedgerEntry[];
  /** Length of the file up to the end of its last whole entry. */
  validBytes: number;
  /** The last whole entry lost only its newline. */
  missingNewline: boolean;
}

/**
 * Reads every entry. A last line without a newline is a write that was cut short: it is
 * dropped unless the entry itself is complete. Damage anywhere else is an error, because
 * skipping a lost entry could repeat an external effect.
 */
export function readJournal(path: string): JournalContents {
  const bytes = existsSync(path) ? readFileSync(path) : Buffer.alloc(0);
  const terminated = bytes.lastIndexOf(NEWLINE) + 1;
  const lines = bytes.toString("utf8", 0, terminated).split("\n").slice(0, -1);
  const entries = lines.map((line, index) => {
    const entry = parseEntry(line);
    if (entry === undefined) throw new Error(`Ledger ${path} is damaged: line ${String(index + 1)} is not a ledger entry`);
    return entry;
  });
  const last = parseEntry(bytes.toString("utf8", terminated));
  if (last === undefined) return { entries, validBytes: terminated, missingNewline: false };
  return { entries: [...entries, last], validBytes: bytes.length, missingNewline: true };
}

/** Makes a newly created file survive a power cut. */
function syncDirectory(dir: string): void {
  const fd = openSync(dir, "r");
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

/** Append-only file of entries. Each append is on disk before it returns. */
export class Journal {
  readonly #path: string;
  readonly #fd: number;
  #unusable: string | undefined;

  /** Opens the file for appending, creating it or repairing its last line when needed. */
  static open(path: string): { journal: Journal; entries: LedgerEntry[] } {
    const { entries, validBytes, missingNewline } = readJournal(path);
    const fd = openSync(path, "a", 0o600);
    try {
      ftruncateSync(fd, validBytes);
      if (missingNewline) writeFileSync(fd, "\n");
      fsyncSync(fd);
      syncDirectory(dirname(path));
    } catch (error) {
      closeSync(fd);
      throw error;
    }
    return { journal: new Journal(path, fd), entries };
  }

  private constructor(path: string, fd: number) {
    this.#path = path;
    this.#fd = fd;
  }

  append(entry: LedgerEntry): void {
    if (this.#unusable !== undefined) throw new Error(`Ledger ${this.#path} ${this.#unusable}`);
    try {
      writeFileSync(this.#fd, `${JSON.stringify(entry)}\n`);
      fsyncSync(this.#fd);
    } catch (error) {
      // Part of the line may be in the file; writing after it would damage the ledger.
      this.#unusable = "failed to write earlier; open it again to repair it";
      throw error;
    }
  }

  close(): void {
    if (this.#unusable === "is closed") return;
    this.#unusable = "is closed";
    closeSync(this.#fd);
  }
}
