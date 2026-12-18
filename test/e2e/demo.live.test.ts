import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runDemo } from "../../src/cli/demo.ts";
import { LEDGER_FILE } from "../../src/ledger/ledger.ts";
import { readLedger } from "../../src/ledger/view.ts";
import { summarize } from "../../src/pipeline/reporter.ts";
import { lastFixerResult } from "../../src/pipeline/types.ts";
import { isLive } from "./live.ts";

const MINUTE_MS = 60_000;

// The demo as a user starts it: the real download (the first time), StrykerJS, Vitest, git and Omega.
describe.skipIf(!isLive)("acceptance (d): nightaudit demo", () => {
  let dir: string;
  beforeAll(() => {
    dir = join(mkdtempSync(join(realpathSync(tmpdir()), "nightaudit-e2e-demo-")), "demo");
  });
  afterAll(() => {
    rmSync(join(dir, ".."), { recursive: true, force: true });
  });

  it("audits 2 commits: 1 merged, 1 suspected bug", { timeout: 15 * MINUTE_MS }, async () => {
    const output = { out: (line: string) => void process.stdout.write(`${line}\n`), err: (line: string) => void process.stderr.write(`${line}\n`) };
    expect(await runDemo(process.cwd(), process.env, { dir }, output)).toBe(0);
    const ledger = readLedger(join(dir, "clone", LEDGER_FILE));
    const shas = ledger.entries().flatMap((entry) => (entry.type === "queued" ? [entry.sha] : []));
    expect(summarize(ledger, shas)).toEqual({ commits: 2, merged: 1, parked: 1 });
    const bugs = shas.flatMap((sha) => lastFixerResult(ledger, sha)?.fixes.filter(({ state }) => state === "suspected-bug") ?? []);
    expect(bugs).toHaveLength(1);
  });
});
