import { join } from "node:path";
import {
  attachFutureAgiTracing,
  closeFutureAgiTracing,
  FileTraceSink,
  InMemoryTraceSink,
  type TraceEvent,
  type TraceSink,
} from "@future-agi/omega-core";
import type { Env } from "./config/load.ts";

/** Where the traces of the nights are, relative to the audited repository. */
export const TRACE_DIR = ".nightaudit/traces";

/** How long `close` waits for the last writes and for Future AGI. */
export const CLOSE_TIMEOUT_MS = 10_000;

/** Where Omega's events go: to `local`, and also to Future AGI when `env` has both of its keys. */
export function traceSink(env: Env, local: TraceSink = new InMemoryTraceSink({ maxEvents: 10_000 })): TraceSink {
  return attachFutureAgiTracing(local, env);
}

/** The trace of one night. */
export interface NightTrace {
  sink: TraceSink;
  /** Waits for the pending writes and the flush, for a limited time. Never rejects. */
  close: () => Promise<void>;
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Resolves after `ms` without keeping the process alive. */
function timeout(ms: number): { promise: Promise<"timeout">; cancel: () => void } {
  let timer: NodeJS.Timeout | undefined;
  const promise = new Promise<"timeout">((resolve) => {
    timer = setTimeout(() => {
      resolve("timeout");
    }, ms);
    timer.unref();
  });
  return {
    promise,
    cancel: () => {
      clearTimeout(timer);
    },
  };
}

/** Writes to `file` and never rejects: logs the first error and drops the rest. */
function safeSink(file: TraceSink, log: (line: string) => void): { sink: TraceSink; pending: Set<Promise<void>> } {
  const pending = new Set<Promise<void>>();
  let hasFailed = false;
  const record = (event: TraceEvent): Promise<void> => {
    const write = Promise.resolve()
      .then(() => file.record(event))
      .catch((error: unknown) => {
        if (hasFailed) return;
        hasFailed = true;
        log(`could not write the trace, so it is incomplete: ${message(error)}`);
      });
    pending.add(write);
    void write.finally(() => pending.delete(write));
    return write;
  };
  return { sink: { record }, pending };
}

/**
 * Opens the trace file of `night` under `dir`; an existing file is continued. Future AGI is added
 * when `env` has its keys. Tracing never fails an audit.
 */
export function openTrace(
  dir: string,
  night: string,
  env: Env,
  log: (line: string) => void,
  flush: () => Promise<void> = closeFutureAgiTracing,
  limitMs = CLOSE_TIMEOUT_MS,
): NightTrace {
  const { sink: local, pending } = safeSink(new FileTraceSink(join(dir, TRACE_DIR, `${night}.json`)), log);
  const close = async (): Promise<void> => {
    const work = (async () => {
      await Promise.all([...pending]);
      await flush();
    })().catch((error: unknown) => {
      log(`could not finish the trace: ${message(error)}`);
    });
    const limit = timeout(limitMs);
    try {
      if ((await Promise.race([work, limit.promise])) === "timeout") log(`the trace was not finished within ${String(limitMs / 1000)} seconds`);
    } finally {
      limit.cancel();
    }
  };
  return { sink: traceSink(env, local), close };
}
