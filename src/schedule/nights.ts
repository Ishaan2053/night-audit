import { existsSync } from "node:fs";
import { join } from "node:path";
import {
  DurableRunController,
  DurableRunDueTaskScheduler,
  DurableRunWorker,
  InMemoryTraceSink,
  OmegaRuntime,
  ProviderRegistry,
  SqliteDurableRunStore,
  ToolRegistry,
  runDueOmegaDurableTaskSchedules,
  tool,
  type DurableRunRecord,
  type ModelProvider,
} from "@future-agi/omega-core";
import { asRecord, asText } from "../adapters/json.ts";
import { refuseApproval } from "../pipeline/workflow.ts";

/** Omega's run store, relative to the audited repository. */
export const NIGHTS_FILE = ".nightaudit/schedule.sqlite";

const SCHEDULE_ID = "nightaudit-nightly";
const DAY_MS = 24 * 3_600_000;
/** The caller allows one tick at a time, so a run that is marked as running but silent for this long is dead. */
const STALE_MS = 60_000;

export interface Night {
  start: string;
  /** Omega's status of the run. */
  status: string;
  error?: string;
}

export interface TickOptions {
  repo: string;
  now: Date;
  /** The start of the night to queue, or undefined when none is due. */
  due: Date | undefined;
  /** Does the work of the night that started at `start`. Throws when it failed. */
  work: (start: Date) => Promise<void>;
  staleMs?: number;
}

/**
 * Runs one tool call for the night in the input. Omega's queue takes agents only, and an agent needs
 * a model; what to do here is fixed, so none is asked.
 */
function nightRuntime(work: TickOptions["work"]): OmegaRuntime {
  let problem: unknown;
  const nightTool = tool({
    name: "nightaudit_run",
    description: "Audit what is merged during one night.",
    inputSchema: { type: "object", properties: { start: { type: "string" } }, required: ["start"] },
    // The ledger skips finished steps and does not repeat effects.
    annotations: { idempotent: true },
    execute: async ({ start }: { start: string }) => {
      problem = undefined;
      try {
        await work(new Date(start));
        return { start };
      } catch (error) {
        problem = error;
        throw error;
      }
    },
  });
  const provider: ModelProvider = {
    id: SCHEDULE_ID,
    supports: ["text"],
    generate: ({ messages }) => {
      const last = messages.at(-1);
      if (last?.role === "tool") {
        // A failed tool call alone does not fail an agent.
        if (problem !== undefined) return Promise.reject(problem instanceof Error ? problem : new Error("the night failed"));
        return Promise.resolve({ content: "done" });
      }
      const start = /\d{4}-\d\d-\d\dT[\d:.]+Z/.exec(JSON.stringify(last?.content))?.[0];
      if (start === undefined) return Promise.reject(new Error("the queued run does not name its night"));
      return Promise.resolve({ content: "", toolCalls: [{ id: "night", name: nightTool.name, arguments: { start } }] });
    },
  };
  return new OmegaRuntime({
    providers: new ProviderRegistry().register(provider),
    tools: new ToolRegistry().register(nightTool),
    approveTool: refuseApproval,
    // The run that the night starts traces itself.
    autoTracing: false,
  });
}

function toNight({ metadata, status, error }: DurableRunRecord): Night {
  const start = asText(asRecord(metadata?.["durableTaskScheduleDueState"])["nextRunAt"]);
  // Omega keeps an empty error for a run that succeeded.
  return { start, status, ...(error && { error }) };
}

/**
 * One tick, as in Omega cookbook recipe 41: queues the night if it is due and not queued yet, then
 * works on the queue. A night whose process died is continued; one that failed is tried three times.
 * Returns the nights that it worked on.
 */
export async function tick({ repo, now, due, work, staleMs = STALE_MS }: TickOptions): Promise<Night[]> {
  const store = await SqliteDurableRunStore.open(join(repo, NIGHTS_FILE));
  try {
    // Without a sink of its own, the controller takes one from `process.env`.
    const trace = new InMemoryTraceSink({ maxEvents: 10_000 });
    const controller = new DurableRunController({ runtime: nightRuntime(work), store, trace });
    if (due !== undefined) {
      const start = due.toISOString();
      const queue = new DurableRunDueTaskScheduler({
        controller,
        resolveRun: () => ({
          agent: { id: SCHEDULE_ID, name: "Night Audit", instructions: "Audit the night.", model: SCHEDULE_ID, tools: ["nightaudit_run"] },
          input: { input: `Audit the night that starts at ${start}` },
        }),
      });
      // Omega adds a day to the last run. Derived from the due time, so that it follows the local clock.
      const lastRunAt = new Date(due.getTime() - DAY_MS).toISOString();
      await runDueOmegaDurableTaskSchedules({
        schedules: [{ scheduleId: SCHEDULE_ID, taskId: "night", cadence: "daily", lastRunAt }],
        queue,
        now: now.toISOString(),
      });
    }
    const { runs } = await new DurableRunWorker({ controller, workerId: SCHEDULE_ID, recoverStaleAfterMs: staleMs }).run();
    return runs.map(toNight);
  } finally {
    store.close();
  }
}

/** The night that was queued last. */
export async function latestNight(repo: string): Promise<Night | undefined> {
  const file = join(repo, NIGHTS_FILE);
  if (!existsSync(file)) return undefined;
  const store = await SqliteDurableRunStore.open(file);
  try {
    const records = await store.list();
    const latest = [...records].sort((a, b) => a.createdAt.localeCompare(b.createdAt)).at(-1);
    return latest && toNight(latest);
  } finally {
    store.close();
  }
}
