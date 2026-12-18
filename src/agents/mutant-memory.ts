import { createHash } from "node:crypto";
import { FileMemoryStore, type MemoryRecord } from "@future-agi/omega-core";
import type { Mutant } from "../adapters/types.ts";
import type { Clock } from "../clock.ts";

/** Where the memory is kept, relative to the main checkout. */
export const MEMORY_FILE = ".nightaudit/memory.json";

/** How long a mutant that could not be killed is not tried again. */
export const MEMORY_DAYS = 30;

const DAY_MS = 24 * 60 * 60_000;
/** Lines before and after the mutated line that belong to the key. */
const CONTEXT_LINES = 5;
const TAG = "surviving-mutant";

/** A mutant that Tirion could not kill on an earlier night. */
export interface RememberedMutant {
  /** See `memoryKey`. */
  key: string;
  /** When it was remembered first, as an ISO time. */
  firstSeen: string;
}

export interface MutantMemory {
  /** The record of the mutant, unless there is none or it expired. `source` is the text of its file. */
  find(mutant: Mutant, source: string): Promise<RememberedMutant | undefined>;
  /** Records that the mutant survived the attempts on `commit`. Keeps the first time it was seen. */
  remember(mutant: Mutant, source: string, commit: string): Promise<void>;
  /** Drops the record of the mutant, such as after new tests killed it. */
  forget(mutant: Mutant, source: string): Promise<void>;
}

export interface MutantMemoryOptions {
  /** The JSON file of the store. */
  file: string;
  /** The audited repository, `owner/name`. */
  repo: string;
  clock: Clock;
  log: (line: string) => void;
}

/**
 * Identifies a mutant by its file, mutation, replacement and the original line with 5 lines before and
 * after, without trailing spaces. Without the line number, so that code that moved still matches.
 */
export function memoryKey(mutant: Mutant, source: string): string {
  const lines = source.split("\n");
  const index = mutant.line - 1;
  const context = lines.slice(Math.max(0, index - CONTEXT_LINES), index + CONTEXT_LINES + 1).map((line) => line.trimEnd());
  const text = JSON.stringify([mutant.file, mutant.mutator, mutant.replacement, context]);
  return createHash("sha256").update(text).digest("hex");
}

interface Fields {
  key: string;
  file: string;
  firstSeen: string;
  lastSeen: string;
  commit: string;
}

function fieldsOf(record: MemoryRecord): Fields | undefined {
  const { key, file, firstSeen, lastSeen, commit } = record.metadata ?? {};
  const texts = [key, file, firstSeen, lastSeen, commit];
  if (!texts.every((value) => typeof value === "string")) return undefined;
  return { key, file, firstSeen, lastSeen, commit } as Fields;
}

/**
 * The memory of mutants that Tirion could not kill, in a `FileMemoryStore` of Omega. After the first
 * error of the store, such as a damaged file, it logs once and remembers nothing: the file is left alone.
 */
export function openMutantMemory({ file, repo, clock, log }: MutantMemoryOptions): MutantMemory {
  const store = new FileMemoryStore(file, { encryption: false, embedder: null });
  let failed = false;

  const guarded = async <T>(fallback: T, work: () => Promise<T>): Promise<T> => {
    if (failed) return fallback;
    try {
      return await work();
    } catch (error) {
      failed = true;
      log(`the memory of tried mutants is not used: ${error instanceof Error ? error.message : String(error)}`);
      return fallback;
    }
  };

  const isExpired = ({ firstSeen }: Fields): boolean => {
    const first = Date.parse(firstSeen);
    return Number.isNaN(first) || clock.now().getTime() - first >= MEMORY_DAYS * DAY_MS;
  };

  /** The record of the key that has not expired. Deletes the expired ones that it sees. */
  const current = async (key: string): Promise<{ record: MemoryRecord; fields: Fields } | undefined> => {
    const records = await store.list("workspace");
    let found: { record: MemoryRecord; fields: Fields } | undefined;
    for (const record of records) {
      const fields = fieldsOf(record);
      if (record.workspaceId !== repo || fields === undefined || !record.tags.includes(TAG)) continue;
      if (isExpired(fields)) await store.delete(record.id);
      else if (fields.key === key) found ??= { record, fields };
    }
    return found;
  };

  return {
    find: (mutant, source) =>
      guarded(undefined, async () => {
        const found = await current(memoryKey(mutant, source));
        return found === undefined ? undefined : { key: found.fields.key, firstSeen: found.fields.firstSeen };
      }),
    remember: (mutant, source, commit) =>
      guarded(undefined, async () => {
        const key = memoryKey(mutant, source);
        const now = clock.now().toISOString();
        const found = await current(key);
        if (found !== undefined) {
          // `update` replaces the whole metadata.
          await store.update(found.record.id, { metadata: { ...found.fields, lastSeen: now, commit } });
          return;
        }
        const content = `Tirion could not kill the mutant ${mutant.mutator} (replaced with ${mutant.replacement}) in ${mutant.file}.`;
        const metadata = { key, file: mutant.file, firstSeen: now, lastSeen: now, commit };
        await store.put({ kind: "semantic", scope: "workspace", workspaceId: repo, content, tags: [TAG], importance: 0.5, metadata });
      }),
    forget: (mutant, source) =>
      guarded(undefined, async () => {
        const found = await current(memoryKey(mutant, source));
        if (found !== undefined) await store.delete(found.record.id);
      }),
  };
}
