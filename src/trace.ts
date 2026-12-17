import { attachFutureAgiTracing, InMemoryTraceSink, type TraceSink } from "@future-agi/omega-core";
import type { Env } from "./config/load.ts";

/** Where Omega's events go: to `local`, and also to Future AGI when `env` has both of its keys. */
export function traceSink(env: Env, local: TraceSink = new InMemoryTraceSink({ maxEvents: 10_000 })): TraceSink {
  return attachFutureAgiTracing(local, env);
}
