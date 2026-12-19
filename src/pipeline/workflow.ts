import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import {
  AgentWorkflowRunner,
  OmegaRuntime,
  ToolRegistry,
  defineWorkflow,
  inputStep,
  outputStep,
  tool,
  toolStep,
  workflowToMermaid,
  type AgentWorkflow,
  type AgentWorkflowCheckpoint,
  type ToolApprovalDecision,
  type TraceSink,
} from "@future-agi/omega-core";
import { asArray, asRecord } from "../adapters/json.ts";
import { COMMIT_STAGES, type CommitStage } from "./types.ts";

/** Relative to the audited repository. */
export const WORKFLOW_FILE = ".nightaudit/workflow.json";

/** Change it when the steps of the workflow change, so that an old checkpoint is not used. */
const FORMAT = 1;

/** The commits of one workflow run. */
export interface Batch {
  id: string;
  shas: readonly string[];
}

export interface SavedBatch extends Batch {
  checkpoint?: AgentWorkflowCheckpoint;
}

export interface BatchSteps {
  commit: (sha: string, stage: CommitStage) => Promise<string>;
  reporter: (batch: Batch) => Promise<string>;
}

/** Nobody is there at night to ask, so everything that needs approval is refused. */
export function refuseApproval(): ToolApprovalDecision {
  return { approved: false, reason: "Night Audit runs unattended and approves nothing" };
}

function saveBatch(file: string, batch: SavedBatch): void {
  mkdirSync(dirname(file), { recursive: true });
  // Write then rename: a kill during the write leaves the previous checkpoint whole.
  writeFileSync(`${file}.tmp`, JSON.stringify({ format: FORMAT, ...batch }));
  renameSync(`${file}.tmp`, file);
}

function parse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/**
 * The workflow that an earlier process did not finish. A file that cannot be used counts as none:
 * a new workflow skips all steps that the ledger has as finished.
 */
export function loadUnfinishedBatch(file: string): SavedBatch | undefined {
  if (!existsSync(file)) return undefined;
  const saved = asRecord(parse(readFileSync(file, "utf8")));
  if (saved["format"] !== FORMAT || typeof saved["id"] !== "string" || asArray(saved["shas"]).length === 0) return undefined;
  // Only `saveBatch` writes this format.
  const batch = saved as unknown as SavedBatch;
  return batch.checkpoint?.phase === "finished" ? undefined : batch;
}

/** The tool that each step of the workflow calls. */
const STEP_TOOL = "nightaudit_step";

/** The workflow of a batch: one step per commit and stage, then the reporter. Runs nothing. */
export function defineBatchWorkflow(shas: readonly string[]): AgentWorkflow {
  return defineWorkflow({
    id: "nightaudit",
    name: "Night Audit",
    steps: [
      inputStep(),
      ...shas.flatMap((sha) => COMMIT_STAGES.map((stage) => toolStep(`${sha}-${stage}`, STEP_TOOL, { arguments: { sha, stage } }))),
      toolStep("reporter", STEP_TOOL, { arguments: { stage: "reporter" } }),
      outputStep("final"),
    ],
  }).workflow;
}

/** The workflow of a batch of `commits` example commits as Mermaid text, for the README. */
export function batchDiagram(commits: number): string {
  const shas = Array.from({ length: commits }, (_, index) => `commit${String(index + 1)}`);
  return workflowToMermaid(defineBatchWorkflow(shas), { direction: "LR" });
}

/**
 * Runs a batch as an Omega workflow with one step per commit and stage, or continues it after its
 * last checkpoint. The step that was running when the process died runs again. Without `trace`,
 * Omega's events stay in memory.
 */
export async function runBatch(file: string, batch: SavedBatch, steps: BatchSteps, trace?: TraceSink): Promise<void> {
  const { id, shas, checkpoint } = batch;
  const problems: unknown[] = [];
  const stageTool = tool({
    name: STEP_TOOL,
    description: "Run one stage of Night Audit for one commit, or the reporter for all.",
    inputSchema: {
      type: "object",
      properties: { sha: { type: "string" }, stage: { type: "string" } },
      required: ["stage"],
    },
    // The ledger skips finished steps and does not repeat effects.
    annotations: { idempotent: true },
    execute: async ({ sha, stage }: { sha?: string; stage: string }) => {
      try {
        const commitStage = COMMIT_STAGES.find((name) => name === stage);
        // The results stay in the ledger: each checkpoint contains the output of every step.
        return sha === undefined || commitStage === undefined
          ? await steps.reporter({ id, shas })
          : await steps.commit(sha, commitStage);
      } catch (error) {
        // Omega passes on only the message.
        problems.push(error);
        throw error;
      }
    },
  });
  const workflow = defineBatchWorkflow(shas);
  const runner = new AgentWorkflowRunner({
    runtime: new OmegaRuntime({
      tools: new ToolRegistry().register(stageTool),
      approveTool: refuseApproval,
      // Otherwise Omega sends traces when `process.env` has the keys of Future AGI.
      autoTracing: false,
      ...(trace && { trace }),
    }),
    // Our own ledger has this role.
    journal: false,
    maxSupersteps: shas.length * COMMIT_STAGES.length + 10,
    superstepBudget: "per-invocation",
    // Awaited by the runner, so each checkpoint is on disk before the next step starts.
    onCheckpoint: (next) => {
      saveBatch(file, { id, shas, checkpoint: next });
    },
  });
  if (checkpoint === undefined) saveBatch(file, { id, shas });
  const run = checkpoint
    ? await runner.resume(workflow, { input: {} }, { checkpoint })
    : await runner.run(workflow, { input: {} });
  if (problems.length > 0) throw problems[0];
  if (run.status !== "succeeded") throw new Error(`the workflow ${run.status}: ${run.statusReason ?? "no reason given"}`);
}
