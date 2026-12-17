/**
 * Spike: does a checkpointed Omega workflow continue after `kill -9`? See docs/SPIKES.md.
 * Based on Omega cookbook recipe 39. Tool steps only, so no model is called.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import {
  AgentWorkflowRunner,
  OmegaRuntime,
  ToolRegistry,
  defineWorkflow,
  inputStep,
  outputStep,
  tool,
  toolStep,
  type AgentWorkflowCheckpoint,
} from "@future-agi/omega-core";

const STEPS = ["step-1", "step-2", "step-3"];

export interface SpikeOptions {
  dir: string;
  stepMs: number;
  log: (line: string) => void;
}

/** Appends `key` to the log unless it is already there. Returns whether it wrote. */
export function appendOnce(file: string, key: string): boolean {
  if (existsSync(file) && readFileSync(file, "utf8").split("\n").includes(key)) return false;
  appendFileSync(file, `${key}\n`);
  return true;
}

function saveCheckpoint(file: string, checkpoint: AgentWorkflowCheckpoint): void {
  // Write then rename: a kill during the write leaves the previous checkpoint whole.
  writeFileSync(`${file}.tmp`, JSON.stringify(checkpoint));
  renameSync(`${file}.tmp`, file);
}

function loadCheckpoint(file: string): AgentWorkflowCheckpoint | undefined {
  if (!existsSync(file)) return undefined;
  return JSON.parse(readFileSync(file, "utf8")) as AgentWorkflowCheckpoint;
}

/** Runs the workflow, or continues it from the checkpoint saved in `dir`. Returns the final status. */
export async function runSpike({ dir, stepMs, log }: SpikeOptions): Promise<string> {
  mkdirSync(dir, { recursive: true });
  const checkpointFile = join(dir, "checkpoint.json");
  const work = tool({
    name: "spike_work",
    description: "Append one line to spike.log, then sleep.",
    inputSchema: { type: "object", properties: { key: { type: "string" } }, required: ["key"] },
    execute: async ({ key }: { key: string }) => {
      const wrote = appendOnce(join(dir, "spike.log"), key);
      log(`${key}: ${wrote ? "line written" : "line already there, not repeated"}; working`);
      await sleep(stepMs);
      log(`${key}: finished`);
      return { key, wrote };
    },
  });
  const { workflow } = defineWorkflow({
    id: "spike-resume",
    name: "Resume spike",
    steps: [
      inputStep(),
      ...STEPS.map((key) => toolStep(key, work.name, { arguments: { key } })),
      outputStep("final"),
    ],
  });
  const runner = new AgentWorkflowRunner({
    runtime: new OmegaRuntime({ tools: new ToolRegistry().register(work) }),
    // Awaited by the runner, so each checkpoint is on disk before the next step starts.
    onCheckpoint: (checkpoint) => {
      saveCheckpoint(checkpointFile, checkpoint);
    },
  });

  const checkpoint = loadCheckpoint(checkpointFile);
  if (checkpoint?.phase === "finished") {
    log("already finished; use --reset to start again");
    return "succeeded";
  }
  log(checkpoint ? `resuming at ${checkpoint.nextNodeIds.join(", ") || "the failed step"}` : "starting");
  const run = checkpoint
    ? await runner.resume(workflow, { input: {} }, { checkpoint })
    : await runner.run(workflow, { input: {} });
  log(`workflow ${run.status}`);
  return run.status;
}

if (import.meta.main) {
  const dir = join(import.meta.dirname, "..", ".nightaudit", "spike");
  if (process.argv.includes("--reset")) rmSync(dir, { recursive: true, force: true });
  const status = await runSpike({
    dir,
    stepMs: 20_000,
    log: (line) => {
      console.log(`${new Date().toISOString()} [${String(process.pid)}] ${line}`);
    },
  });
  process.exitCode = status === "succeeded" ? 0 : 1;
}
