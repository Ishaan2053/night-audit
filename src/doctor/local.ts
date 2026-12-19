import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { mkdir, mkdtemp, rename, rm, statfs, writeFile } from "node:fs/promises";
import { freemem, platform, tmpdir, totalmem } from "node:os";
import { join } from "node:path";
import { isProcessAlive } from "../cli/status.ts";
import { CONFIG_FILE, loadConfig, resolveSecrets, type Env } from "../config/load.ts";
import type { Language, NightAuditConfig } from "../config/schema.ts";
import { findClaude, findGh, findGit, findPackageManager, findPython, findTirion } from "../git/executable.ts";
import { lastBeat } from "../heartbeat/beats.ts";
import { detectNode, detectProject } from "../init/detect.ts";
import { LEDGER_FILE } from "../ledger/ledger.ts";
import { readLedger } from "../ledger/view.ts";
import type { Check, CheckResult } from "./checks.ts";

export type Program = "git" | "gh" | "tirion" | "claude" | "python3" | "npm" | "pnpm" | "yarn";

/** Everything that looks at the machine, so that tests can fake it. */
export interface LocalProbes {
  rename: (from: string, to: string) => Promise<void>;
  /** Bytes free for this user on the file system of the path. */
  freeDisk: (path: string) => Promise<number>;
  /** Bytes of memory that a run can use. */
  memory: () => number;
  /** Absolute path of a program; throws when it is missing. */
  findProgram: (name: Program) => string;
  /** Whether git ignores the path, relative to the repository at `cwd`. */
  isIgnored: (cwd: string, path: string) => Promise<boolean>;
  isAlive: (pid: number) => boolean;
  nodeVersion: string;
  /** The text of a file; undefined when it is missing or cannot be read. */
  readText: (path: string) => string | undefined;
}

const GB = 1024 ** 3;
const MIN_DISK_BYTES = 2 * GB;
const MIN_MEMORY_BYTES = 4 * GB;
const MIN_NODE: readonly [number, number] = [22, 18];
const GIT_TIMEOUT_MS = 10_000;
/** Environment variables that hold secrets, besides the Slack webhook that the config names. */
const SECRET_VARIABLES = ["GITHUB_TOKEN", "SONAR_TOKEN", "FI_API_KEY", "FI_SECRET_KEY", "NIGHTAUDIT_SLACK_WEBHOOK"];

const FINDERS: Readonly<Record<Program, () => string>> = {
  git: () => findGit(),
  gh: () => findGh(),
  tirion: () => findTirion(),
  claude: () => findClaude(),
  python3: () => findPython(),
  npm: () => findPackageManager("npm").join(" "),
  pnpm: () => findPackageManager("pnpm").join(" "),
  yarn: () => findPackageManager("yarn").join(" "),
};

const INSTALL_HINTS: Readonly<Record<Program, string>> = {
  git: "install git with the system package manager",
  gh: "install the GitHub CLI (gh) and sign in with 'gh auth login'",
  tirion: "install Tirion so that 'tirion' is next to node, in a system directory or in ~/.local/bin",
  claude: "install Claude Code and sign in, or set agents.model to none",
  python3: "install python3 with the system package manager",
  npm: "install Node.js with npm",
  pnpm: "install pnpm, or enable Corepack with 'corepack enable'",
  yarn: "install yarn, or enable Corepack with 'corepack enable'",
};

/** `git check-ignore -q`: exit 0 is ignored, 1 is not, anything else is an error. */
function gitIgnores(cwd: string, path: string): Promise<boolean> {
  return new Promise((resolve, reject) => {
    execFile(findGit(), ["check-ignore", "-q", path], { cwd, timeout: GIT_TIMEOUT_MS }, (error, _stdout, stderr) => {
      if (error === null) resolve(true);
      else if (error.code === 1) resolve(false);
      else reject(new Error(`git check-ignore failed: ${stderr.trim() || error.message}`));
    });
  });
}

export const systemProbes: LocalProbes = {
  rename,
  freeDisk: async (path) => {
    const { bavail, bsize } = await statfs(path);
    return bavail * bsize;
  },
  // macOS counts its file cache as used memory, so its free memory says little.
  memory: () => (platform() === "darwin" ? totalmem() : freemem()),
  findProgram: (name) => FINDERS[name](),
  isIgnored: gitIgnores,
  isAlive: isProcessAlive,
  nodeVersion: process.versions.node,
  readText: (path) => {
    try {
      return readFileSync(path, "utf8");
    } catch {
      return undefined;
    }
  },
};

function gigabytes(bytes: number): string {
  return `${(bytes / GB).toFixed(1)} GB`;
}

function hasCode(error: unknown, code: string): boolean {
  return error instanceof Error && "code" in error && error.code === code;
}

/** The values of all secret variables, for the redactor. */
export function secretValues(env: Env, config: NightAuditConfig | undefined): (string | undefined)[] {
  const names = config === undefined ? SECRET_VARIABLES : [...SECRET_VARIABLES, config.report.slackWebhookEnv];
  const fromConfig = config === undefined ? [] : (Object.values(resolveSecrets(config, env)) as (string | undefined)[]);
  return [...names.map((name) => env[name]), ...fromConfig];
}

export type ConfigState = { config: NightAuditConfig; problem?: undefined } | { config?: undefined; problem: string };

export function readDoctorConfig(cwd: string, env: Env): ConfigState {
  try {
    return { config: loadConfig(join(cwd, CONFIG_FILE), env).config };
  } catch (error) {
    return { problem: error instanceof Error ? error.message : String(error) };
  }
}

function configCheck(state: ConfigState): Check {
  return {
    name: "config",
    run: () =>
      state.problem === undefined
        ? { status: "ok", detail: `${CONFIG_FILE} is valid` }
        : { status: "fail", detail: state.problem, fix: `correct ${CONFIG_FILE}, or create it with 'nightaudit init'` },
  };
}

function sonarTokenCheck(env: Env): Check {
  return {
    name: "SONAR_TOKEN",
    run: () =>
      (env["SONAR_TOKEN"]?.trim() ?? "") !== ""
        ? { status: "ok", detail: "set" }
        : { status: "fail", detail: "missing", fix: "export SONAR_TOKEN with a SonarQube token (My Account > Security)" },
  };
}

export function isNodeSupported(version: string): boolean {
  const [major = 0, minor = 0] = version.split(".").map(Number);
  return major > MIN_NODE[0] || (major === MIN_NODE[0] && minor >= MIN_NODE[1]);
}

function nodeCheck(version: string): Check {
  const minimum = MIN_NODE.join(".");
  return {
    name: "node",
    run: () =>
      isNodeSupported(version)
        ? { status: "ok", detail: version }
        : { status: "fail", detail: `${version} is below ${minimum}`, fix: `install Node.js ${minimum} or newer` },
  };
}

function programResult(probes: LocalProbes, program: Program, missing: "fail" | "warn"): CheckResult {
  try {
    return { status: "ok", detail: probes.findProgram(program) };
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return { status: missing, detail, fix: INSTALL_HINTS[program] };
  }
}

function programCheck(probes: LocalProbes, program: Program): Check {
  return { name: program, run: () => programResult(probes, program, "fail") };
}

function languageTool(cwd: string, language: Language): Program {
  if (language === "python") return "python3";
  const project = language === "typescript" ? detectNode(cwd) : detectProject(cwd);
  if (project === undefined) throw new Error("no Node project with Vitest, Jest, Mocha or node --test found");
  return project.language === "typescript" ? project.packageManager : "python3";
}

function languageToolCheck(cwd: string, config: NightAuditConfig, probes: LocalProbes): Check {
  return {
    name: "language tool",
    run: () => {
      const program = languageTool(cwd, config.language);
      const result = programResult(probes, program, "fail");
      return { ...result, detail: `${program}: ${result.detail}` };
    },
  };
}

function diskCheck(cwd: string, probes: LocalProbes): Check {
  return {
    name: "disk",
    run: async () => {
      const free = await probes.freeDisk(cwd);
      const detail = `${gigabytes(free)} free`;
      if (free >= MIN_DISK_BYTES) return { status: "ok", detail };
      return { status: "fail", detail, fix: `free at least ${gigabytes(MIN_DISK_BYTES)}: installs and worktrees need room` };
    },
  };
}

/** Renames a directory into another one, both new, inside one new temporary directory. */
async function tryRename(probes: LocalProbes): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), "nightaudit-doctor-"));
  try {
    await mkdir(join(root, "from"));
    await writeFile(join(root, "from", "file"), "");
    await mkdir(join(root, "to"));
    await probes.rename(join(root, "from"), join(root, "to", "moved"));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

function renameCheck(probes: LocalProbes): Check {
  return {
    name: "rename",
    run: async () => {
      try {
        await tryRename(probes);
        return { status: "ok", detail: "a directory can be renamed" };
      } catch (error) {
        if (!hasCode(error, "EXDEV")) throw error;
        const fix = "start Night Audit from a normal terminal";
        return { status: "fail", detail: "EXDEV: this shell is a sandbox in which installations fail", fix };
      }
    },
  };
}

function memoryCheck(probes: LocalProbes): Check {
  return {
    name: "memory",
    run: () => {
      const bytes = probes.memory();
      const detail = `${gigabytes(bytes)} available`;
      if (bytes >= MIN_MEMORY_BYTES) return { status: "ok", detail };
      return { status: "warn", detail, fix: `close other programs: test runs and mutation testing want ${gigabytes(MIN_MEMORY_BYTES)}` };
    },
  };
}

function slackCheck(env: Env, config: NightAuditConfig): Check {
  const name = config.report.slackWebhookEnv;
  return {
    name: "Slack webhook",
    run: () =>
      resolveSecrets(config, env).slackWebhook === undefined
        ? { status: "warn", detail: `${name} missing`, fix: `export ${name} to get the morning message in Slack` }
        : { status: "ok", detail: `${name} set` },
  };
}

function claudeCheck(config: NightAuditConfig, probes: LocalProbes): Check {
  return {
    name: "claude",
    run: () =>
      config.agents.model === "claude-plan"
        ? programResult(probes, "claude", "warn")
        : { status: "ok", detail: `not needed: agents.model is ${config.agents.model}` },
  };
}

function retryAdvice(machine: number, other: number, queued: number): string {
  const parts = [
    ...(machine > 0 ? ["'nightaudit retry --machine' puts the machine failures back in the queue"] : []),
    ...(other > 0 ? ["'nightaudit retry <sha>' puts a parked commit back"] : []),
    ...(queued > 0 ? ["the next 'nightaudit run' continues the queue"] : []),
  ];
  return parts.join("; ");
}

function ledgerCheck(cwd: string): Check {
  return {
    name: "ledger",
    run: () => {
      const ledger = readLedger(join(cwd, LEDGER_FILE));
      const parked = ledger.parked();
      const queued = ledger.queue().length;
      if (parked.length === 0 && queued === 0) return { status: "ok", detail: "nothing parked or queued" };
      const machine = parked.filter(({ cause }) => cause === "machine").length;
      const detail = `${String(parked.length)} parked, ${String(queued)} queued`;
      return { status: "warn", detail, fix: retryAdvice(machine, parked.length - machine, queued) };
    },
  };
}

function runAliveCheck(cwd: string, probes: LocalProbes): Check {
  return {
    name: "run",
    run: () => {
      const beat = lastBeat(cwd);
      if (beat === undefined || beat.event === "end" || !probes.isAlive(beat.pid)) return { status: "ok", detail: "no run is alive" };
      return { status: "warn", detail: `a run is alive (pid ${String(beat.pid)})`, fix: "let it finish, or stop it, before you start another" };
    },
  };
}

function reportsIgnoredCheck(cwd: string, config: NightAuditConfig, probes: LocalProbes): Check {
  const dir = config.report.markdownDir;
  return {
    name: "reports",
    run: async () =>
      (await probes.isIgnored(cwd, `${dir}/runlog-x.md`))
        ? { status: "ok", detail: `${dir}/ is ignored by git` }
        : { status: "warn", detail: `${dir}/ is not ignored by git`, fix: `add '${dir}/' to .git/info/exclude` },
  };
}

const OSRELEASE = "/proc/sys/kernel/osrelease";
const HOUR_MS = 3_600_000;
const WSL_ADVICE = [
  "keep a WSL terminal open for the whole run",
  "switch off sleep on mains power ('powercfg /change standby-timeout-ac 0' in Windows)",
  "do not set a short vmIdleTimeout in %UserProfile%\\.wslconfig",
].join("; ");

const WSL_SLEEP =
  "WSL stops when Windows sleeps or the last terminal closes; run --hours keeps Windows awake unless keepAwake: false, but a closed lid still puts it to sleep";

/** The path of `.wslconfig` under `/mnt/c`, from the Windows user in `USERPROFILE`; undefined without one. */
function wslConfigPath(env: Env): string | undefined {
  const user = (env["USERPROFILE"] ?? "").split(/[\\/]/).findLast((part) => part.trim() !== "");
  return user === undefined ? undefined : `/mnt/c/Users/${user}/.wslconfig`;
}

/** `vmIdleTimeout` in milliseconds from the `[wsl2]` section of a `.wslconfig`; undefined when it is not set. */
function vmIdleTimeout(text: string): number | undefined {
  let section = "";
  let found: number | undefined;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/[#;].*$/, "").trim();
    const header = /^\[(.+)\]$/.exec(line);
    if (header?.[1] !== undefined) section = header[1].trim().toLowerCase();
    const value = /^vmIdleTimeout\s*=\s*(-?\d+)$/i.exec(line)?.[1];
    if (section === "wsl2" && value !== undefined) found = Number(value);
  }
  return found;
}

function shortIdleTimeout(env: Env, hours: number, probes: LocalProbes): CheckResult | undefined {
  const path = wslConfigPath(env);
  const text = path === undefined ? undefined : probes.readText(path);
  const timeout = text === undefined ? undefined : vmIdleTimeout(text);
  if (path === undefined || timeout === undefined || timeout < 0 || timeout >= hours * HOUR_MS) return undefined;
  const detail = `vmIdleTimeout=${String(timeout)} in ${path} stops WSL within the ${String(hours)} hours asked for`;
  return { status: "fail", detail, fix: `remove vmIdleTimeout from ${path} or set it above the run, then run 'wsl --shutdown'; ${WSL_ADVICE}` };
}

/** WSL stops when Windows sleeps or goes idle; only listed in WSL. */
function wslCheck(env: Env, hours: number | undefined, probes: LocalProbes, kernel: string): Check {
  return {
    name: "wsl",
    run: () => {
      if (hours === undefined) return { status: "ok", detail: `WSL kernel ${kernel}` };
      const failed = shortIdleTimeout(env, hours, probes);
      if (failed !== undefined) return failed;
      if (hours <= 1) return { status: "ok", detail: `WSL kernel ${kernel}` };
      return { status: "warn", detail: `WSL kernel ${kernel}: ${WSL_SLEEP}`, fix: WSL_ADVICE };
    },
  };
}

/** The `wsl` check in WSL, else none. */
function wslChecks(env: Env, hours: number | undefined, probes: LocalProbes): Check[] {
  const kernel = probes.readText(OSRELEASE)?.trim();
  return kernel !== undefined && /microsoft/i.test(kernel) ? [wslCheck(env, hours, probes, kernel)] : [];
}

function configChecks(cwd: string, env: Env, config: NightAuditConfig, probes: LocalProbes): Check[] {
  return [
    languageToolCheck(cwd, config, probes),
    slackCheck(env, config),
    claudeCheck(config, probes),
    reportsIgnoredCheck(cwd, config, probes),
  ];
}

/**
 * The checks of the machine and the repository. Those that need the config are left out when it is invalid;
 * `wsl` is listed only in WSL. `hours` is the `--hours` of doctor.
 */
export function localChecks(cwd: string, env: Env, state: ConfigState, probes: LocalProbes = systemProbes, hours?: number): Check[] {
  return [
    configCheck(state),
    sonarTokenCheck(env),
    nodeCheck(probes.nodeVersion),
    ...(["git", "gh", "tirion"] as const).map((program) => programCheck(probes, program)),
    diskCheck(cwd, probes),
    renameCheck(probes),
    memoryCheck(probes),
    ledgerCheck(cwd),
    runAliveCheck(cwd, probes),
    ...wslChecks(env, hours, probes),
    ...(state.config === undefined ? [] : configChecks(cwd, env, state.config, probes)),
  ];
}
