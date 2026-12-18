import { existsSync, readFileSync } from "node:fs";
import { cp, mkdir, mkdtemp, readdir, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { asRecord } from "./json.ts";

/** The library that property tests import. */
export type FuzzLibrary = "fast-check" | "hypothesis";

/** Version 5 does not load in Jest. */
export const FAST_CHECK_VERSION = "4.11.1";
/** No exact version: new ones need Python 3.11. */
export const HYPOTHESIS_REQUIREMENT = "hypothesis>=6";
export const NPM_REGISTRY = "https://registry.npmjs.org/";

/** Runs npm with these arguments in `cwd`. */
export type NpmInstall = (args: readonly string[], cwd: string) => Promise<void>;

function installedVersion(packageDir: string): string | undefined {
  try {
    const { version } = asRecord(JSON.parse(readFileSync(join(packageDir, "package.json"), "utf8")));
    return typeof version === "string" ? version : undefined;
  } catch {
    return undefined;
  }
}

/** Moves every package from `from` into `to`. fast-check itself last, so it is there only when the rest is. */
async function movePackages(from: string, to: string): Promise<void> {
  const entries = (await readdir(from)).filter((name) => !name.startsWith("."));
  const ordered = [...entries.filter((name) => name !== "fast-check"), "fast-check"];
  await mkdir(to, { recursive: true });
  for (const name of ordered) {
    await rm(join(to, name), { recursive: true, force: true });
    await move(join(from, name), join(to, name));
  }
}

/** Some file systems, such as overlays, cannot rename a directory; then it is copied. */
async function move(from: string, to: string): Promise<void> {
  try {
    await rename(from, to);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EXDEV") throw error;
    await cp(from, to, { recursive: true, verbatimSymlinks: true });
  }
}

/**
 * Installs fast-check into `<home>/node_modules`, where tests in the worktrees below `home` find it
 * by Node's normal lookup. `home` is the `.nightaudit` directory of the audited repository, so the
 * repository does not change. Nothing happens when that version is there.
 */
export async function ensureFastCheck(home: string, install: NpmInstall): Promise<void> {
  const modules = join(home, "node_modules");
  if (installedVersion(join(modules, "fast-check")) === FAST_CHECK_VERSION) return;
  await mkdir(home, { recursive: true });
  // Moved when complete, so an interrupted install is never used.
  const staging = await mkdtemp(join(home, "installing-fast-check-"));
  try {
    await writeFile(join(staging, "package.json"), '{ "private": true }\n');
    const flags = ["--save-exact", "--ignore-scripts", "--no-audit", "--no-fund", `--registry=${NPM_REGISTRY}`];
    await install(["install", ...flags, `fast-check@${FAST_CHECK_VERSION}`], staging);
    const installed = join(staging, "node_modules");
    if (!existsSync(join(installed, "fast-check"))) throw new Error("npm did not install fast-check");
    await movePackages(installed, modules);
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}
