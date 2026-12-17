import { expect, it } from "vitest";
import { installArgs } from "../../src/adapters/node-install.ts";

it.each([
  ["npm", true, false, "ci --no-audit --no-fund"],
  ["npm", false, false, "install --no-package-lock --no-audit --no-fund"],
  ["pnpm", true, false, "install --frozen-lockfile"],
  ["pnpm", false, false, "install --no-lockfile"],
  ["yarn", true, false, "install --frozen-lockfile"],
  ["yarn", false, false, "install --no-lockfile"],
  ["yarn", true, true, "install --immutable"],
] as const)("%s, lockfile %s, berry %s", (packageManager, hasLockfile, yarnBerry, expected) => {
  expect(installArgs({ packageManager, hasLockfile, yarnBerry }).join(" ")).toBe(expected);
});
