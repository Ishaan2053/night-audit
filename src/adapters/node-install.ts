import { runCommand } from "../git/command.ts";
import { findPackageManager } from "../git/executable.ts";
import type { NodeProject } from "../init/detect.ts";

const INSTALL_TIMEOUT_MS = 15 * 60_000;

type InstallProject = Pick<NodeProject, "packageManager" | "hasLockfile" | "yarnBerry">;

/** Arguments for an install that does not create or change a lockfile. */
export function installArgs({ packageManager, hasLockfile, yarnBerry }: InstallProject): string[] {
  switch (packageManager) {
    case "npm":
      return hasLockfile ? ["ci", "--no-audit", "--no-fund"] : ["install", "--no-package-lock", "--no-audit", "--no-fund"];
    case "pnpm":
      return ["install", hasLockfile ? "--frozen-lockfile" : "--no-lockfile"];
    case "yarn":
      // Yarn 2 and newer cannot install without a lockfile, so there it fails and says so.
      if (yarnBerry) return ["install", "--immutable"];
      return ["install", hasLockfile ? "--frozen-lockfile" : "--no-lockfile"];
  }
}

export async function runPackageManager(
  name: NodeProject["packageManager"],
  args: readonly string[],
  cwd: string,
  env: NodeJS.ProcessEnv,
): Promise<void> {
  const [file, ...prefix] = findPackageManager(name);
  await runCommand(file, [...prefix, ...args], {
    label: `${name} ${args[0] ?? ""}`,
    timeoutMs: INSTALL_TIMEOUT_MS,
    cwd,
    // CI stops pnpm from asking before it replaces node_modules.
    env: { ...env, CI: "true", COREPACK_ENABLE_DOWNLOAD_PROMPT: "0" },
  });
}
