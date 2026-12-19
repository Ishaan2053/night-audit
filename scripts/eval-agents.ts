/**
 * Scores the triage and reviewer agents on the fixed cases in evals/ with Omega's EvalRunner, and writes
 * docs/EVALS.md. It uses the Claude plan, so it runs only with NIGHTAUDIT_LIVE=1, never in `pnpm check`.
 * Run: `NIGHTAUDIT_LIVE=1 pnpm eval:agents`.
 */
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { claudeModel } from "../src/agents/claude-model.ts";
import { DEFAULT_REPEATS, EVALS_REPORT, formatEvalReport, runAgentEvals } from "../src/agents/evals.ts";
import { parseConfig } from "../src/config/schema.ts";
import { findClaude } from "../src/git/executable.ts";
import { createRedactor } from "../src/report/redact.ts";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

function today(): string {
  const now = new Date();
  const pad = (value: number): string => String(value).padStart(2, "0");
  return `${String(now.getFullYear())}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

if (process.env["NIGHTAUDIT_LIVE"] !== "1") {
  console.error("pnpm eval:agents uses the Claude plan: run it with NIGHTAUDIT_LIVE=1.");
  process.exit(2);
}

// The defaults of `agents` in nightaudit.yml: the model a night uses.
const { agents } = parseConfig({ repo: "eval/agents", sonar: { organization: "eval", projectKey: "eval_agents" }, agents: { model: "claude-plan" } });
const count = { calls: 0, tokens: 0 };
const model = claudeModel({
  executable: findClaude(),
  model: agents.claudeModel,
  timeoutSec: agents.timeoutSec,
  env: process.env,
  redact: createRedactor(),
  count,
});
const results = await runAgentEvals(ROOT, model, DEFAULT_REPEATS);
await writeFile(join(ROOT, EVALS_REPORT), formatEvalReport(results, { date: today(), model: agents.claudeModel, repeats: DEFAULT_REPEATS }));
for (const { agent, result } of results) {
  console.log(`${agent}: score ${result.score.toFixed(2)}, ${String(result.passedCases)} of ${String(result.caseResults.length)} cases passed`);
}
console.log(`${String(count.calls)} calls of claude, ${String(count.tokens)} tokens. Written: ${EVALS_REPORT}`);
