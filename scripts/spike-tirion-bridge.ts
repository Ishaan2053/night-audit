/**
 * Spike: can Omega run headless Tirion as a command-line subagent? See docs/SPIKES.md.
 * Based on Omega cookbook recipe 52.
 */
import { CommandSubagentRunner, LocalSandbox, createShellSubagentProfile } from "@future-agi/omega-core";
import { describeTirionExit, parseTirionResult } from "../src/tirion/result.ts";

const TIRION_TIMEOUT_SEC = 120;
const PROMPT = "Reply with the single word READY";
// The sandbox passes on only PATH, HOME and similar; Tirion may also need these to find its login.
const PASSED_ENV = ["ANTHROPIC_API_KEY", "OPENAI_API_KEY", "XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_STATE_HOME"];

function passedEnv(): Record<string, string> {
  return Object.fromEntries(
    PASSED_ENV.flatMap((name) => {
      const value = process.env[name];
      return value === undefined ? [] : [[name, value]];
    }),
  );
}

const run = await new CommandSubagentRunner().run({
  task: PROMPT,
  // The prompt goes in as an argument, so stdin stays empty.
  stdin: "",
  profile: createShellSubagentProfile({
    id: "tirion",
    name: "Tirion (headless)",
    command: "tirion",
    args: [
      "--prompt", PROMPT,
      "--mode", "ask",
      "--format", "result-json",
      "--prompt-permission-mode", "fail-on-ask",
      "--timeout", String(TIRION_TIMEOUT_SEC),
    ],
    env: passedEnv(),
    // Longer than Tirion's own limit, so Tirion can still write its result when it times out.
    timeoutMs: (TIRION_TIMEOUT_SEC + 30) * 1000,
  }),
  sandbox: new LocalSandbox({ mode: "local", root: process.cwd(), inheritEnv: false }),
});

console.log(`exit code: ${String(run.exitCode)} (${describeTirionExit(run.exitCode)}), omega status: ${run.status}`);
process.exitCode = run.status === "succeeded" ? 0 : run.exitCode || 1;
try {
  const result = parseTirionResult(run.stdout);
  console.log(`final_text: ${result.finalText}`);
  console.log(`outcome: ${result.outcome}`);
  console.log(`session_id: ${result.sessionId}`);
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  console.error(run.stderr.slice(-2000));
  process.exitCode ||= 1;
}
