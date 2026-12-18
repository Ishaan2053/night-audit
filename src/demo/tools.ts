import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { runPackageManager } from "../adapters/node-install.ts";
import { withoutSecrets } from "../adapters/shared.ts";
import { STRYKER_VERSION, TYPESCRIPT_VERSION } from "../adapters/stryker.ts";

/** The Vitest that the sample repository's tests run with. */
export const VITEST_VERSION = "5.1.2";

/** Installs packages; `runPackageManager` by default. */
export type DemoInstaller = typeof runPackageManager;

function installArgs(): string[] {
  const flags = ["--save-exact", "--ignore-scripts", "--no-audit", "--no-fund", "--registry=https://registry.npmjs.org/"];
  const packages = [
    `@stryker-mutator/core@${STRYKER_VERSION}`,
    `@stryker-mutator/vitest-runner@${STRYKER_VERSION}`,
    `vitest@${VITEST_VERSION}`,
    `typescript@${TYPESCRIPT_VERSION}`,
  ];
  return ["install", ...flags, ...packages];
}

/**
 * Installs StrykerJS and Vitest for the demo under `cacheDir`, where later demos find them. Returns
 * the absolute path of their `node_modules`.
 */
export async function ensureDemoTools(cacheDir: string, install: DemoInstaller = runPackageManager): Promise<string> {
  const root = resolve(cacheDir);
  const target = join(root, `demo-${STRYKER_VERSION}-${VITEST_VERSION}`);
  if (!existsSync(target)) {
    await mkdir(root, { recursive: true });
    // Renamed when complete, so an interrupted install is never used.
    const staging = await mkdtemp(join(root, "installing-"));
    try {
      await writeFile(join(staging, "package.json"), '{ "private": true }\n');
      await install("npm", installArgs(), staging, withoutSecrets());
      await rename(staging, target);
    } finally {
      await rm(staging, { recursive: true, force: true });
    }
  }
  return join(target, "node_modules");
}
