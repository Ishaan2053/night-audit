import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { delimiter, join } from "node:path";
import { runCommand } from "../git/command.ts";

/** Relative to the repository, because its project is installed in editable mode. */
export const VENV_DIR = ".nightaudit/venv";

const VENV_TIMEOUT_MS = 5 * 60_000;
const INSTALL_TIMEOUT_MS = 15 * 60_000;

/** One of our Python helpers in `scripts/`. */
export function helperPath(name: string): string {
  return join(import.meta.dirname, "../../scripts", name);
}

export function venvProgram(repo: string, name: string): string {
  return join(repo, VENV_DIR, "bin", name);
}

/** The Python that has the project and its tools. */
export function venvPython(repo: string): string {
  const python = venvProgram(repo, "python");
  if (!existsSync(python)) throw new Error("The Python environment is not installed in the repository");
  return python;
}

/** Makes the environment active, as its `activate` script would. */
export function venvEnv(repo: string): NodeJS.ProcessEnv {
  const venv = join(repo, VENV_DIR);
  return {
    VIRTUAL_ENV: venv,
    PATH: [join(venv, "bin"), process.env["PATH"] ?? ""].join(delimiter),
    PYTHONHOME: undefined,
    PYTHONPATH: undefined,
    PYTEST_ADDOPTS: undefined,
  };
}

/** Splits arguments from `detectPython`. They have quotes for the shell but no spaces inside them. */
function splitArgs(args: string): string[] {
  return args.replaceAll('"', "").split(" ");
}

/** Creates the environment if needed and installs every entry of `installs` with pip. */
export async function installVenv(
  repo: string,
  python: string,
  installs: readonly string[],
  env: NodeJS.ProcessEnv,
): Promise<void> {
  const venv = join(repo, VENV_DIR);
  // pip comes last, so without it the environment is incomplete.
  if (!existsSync(venvProgram(repo, "pip"))) {
    await runCommand(python, ["-m", "venv", "--clear", venv], {
      label: "python -m venv",
      timeoutMs: VENV_TIMEOUT_MS,
      cwd: repo,
      env,
    });
  }
  // A fix commits what git sees in the worktree.
  await mkdir(venv, { recursive: true });
  await writeFile(join(venv, ".gitignore"), "*\n");
  // `--group` needs a newer pip than some Python versions bring.
  await pipInstall(repo, ["--upgrade pip", ...installs], env);
}

/** Installs every entry of `installs` with pip, into the environment that `installVenv` created. */
export async function pipInstall(repo: string, installs: readonly string[], env: NodeJS.ProcessEnv): Promise<void> {
  for (const args of installs) {
    await runCommand(venvPython(repo), ["-m", "pip", "install", "--no-input", ...splitArgs(args)], {
      label: `pip install ${args}`,
      timeoutMs: INSTALL_TIMEOUT_MS,
      cwd: repo,
      env,
    });
  }
}
