import { realpathSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ownedTempName } from "../temp-name.ts";
import { compareRuns } from "./baseline.ts";
import type { Baseline, TestRun } from "./types.ts";

const SECRET_ENV = ["GITHUB_TOKEN", "GH_TOKEN", "SONAR_TOKEN", "NIGHTAUDIT_SLACK_WEBHOOK", "FI_API_KEY", "FI_SECRET_KEY"];

/** Hides our secrets from processes that run code from the repository or its dependencies. */
export function withoutSecrets(more: readonly string[] = []): NodeJS.ProcessEnv {
  return Object.fromEntries([...SECRET_ENV, ...more].map((name) => [name, undefined]));
}

export async function withTempDir<T>(work: (dir: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(join(realpathSync(tmpdir()), ownedTempName()));
  try {
    return await work(dir);
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 3 });
  }
}

/** Runs the suite `runs` times, one after the other, and compares the results. */
export async function runBaseline(runTests: () => Promise<TestRun>, runs: number): Promise<Baseline> {
  if (!Number.isSafeInteger(runs) || runs < 2) throw new RangeError("A baseline needs at least 2 runs");
  const results: TestRun[] = [];
  while (results.length < runs) results.push(await runTests());
  return compareRuns(results);
}
