import { CommandSubagentRunner, LocalSandbox, createShellSubagentProfile } from "@future-agi/omega-core";

const VORTEX_ENV = [
  "TIRION_VORTEX_TOKEN",
  "TIRION_VORTEX_TOKEN_FILE",
  "TIRION_VORTEX_PROJECT",
  "TIRION_VORTEX_PROJECT_ROOT",
  "TIRION_VORTEX_ORGANIZATION",
  "TIRION_VORTEX_CLOUD",
  "TIRION_VORTEX_SERVER_URL",
];

/**
 * Omega passes on only PATH, HOME and the temp directory. Tirion needs the others to find its
 * login. The GitHub, SonarQube and Slack secrets are left out on purpose.
 */
const PASSED_ENV = [
  "ANTHROPIC_API_KEY",
  "OPENAI_API_KEY",
  "TIRION_HOME",
  "XDG_CONFIG_HOME",
  "XDG_DATA_HOME",
  "XDG_STATE_HOME",
  ...VORTEX_ENV,
];

export interface TirionProcess {
  exitCode: number;
  stdout: string;
  stderr: string;
}

function passedEnv(env: NodeJS.ProcessEnv): Record<string, string> {
  return Object.fromEntries(
    PASSED_ENV.flatMap((name) => {
      const value = env[name];
      return value === undefined || value === "" ? [] : [[name, value]];
    }),
  );
}

/** Masks the values of the secrets that Tirion got, for text that can end up in a report. */
export function maskSecrets(text: string, env: NodeJS.ProcessEnv): string {
  return Object.entries(passedEnv(env))
    .filter(([name]) => /(?:_TOKEN|_API_KEY)$/.test(name))
    .reduce((masked, [, secret]) => masked.replaceAll(secret, "***"), text);
}

/** Runs Tirion once, as a command-line subagent of Omega. A failure to start is exit code 1. */
export async function spawnTirion(
  executable: string,
  args: readonly string[],
  options: { cwd: string; timeoutMs: number; env: NodeJS.ProcessEnv },
): Promise<TirionProcess> {
  const run = await new CommandSubagentRunner().run({
    task: "Headless Tirion run",
    // Tirion adds piped input to the prompt, so there must be none.
    stdin: "",
    profile: createShellSubagentProfile({
      id: "tirion",
      name: "Tirion (headless)",
      command: executable,
      args,
      env: passedEnv(options.env),
      timeoutMs: options.timeoutMs,
    }),
    sandbox: new LocalSandbox({ mode: "local", root: options.cwd, inheritEnv: false }),
  });
  // Stopped by Omega because Tirion did not keep to its own limit.
  const exitCode = run.status === "timed_out" ? 143 : run.exitCode;
  return { exitCode, stdout: run.stdout, stderr: run.stderr };
}
