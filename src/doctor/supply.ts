import { existsSync } from "node:fs";
import { join } from "node:path";
import type { NightAuditConfig } from "../config/schema.ts";
import type { Scope } from "../config/scope.ts";
import { openGit, type Git } from "../git/command.ts";
import { duration } from "../heartbeat/format.ts";
import { planReplay, type ReplayPlan } from "../replay/plan.ts";
import { REPLAY_LEDGER_FILE } from "../replay/replay.ts";
import type { Check, CheckResult } from "./checks.ts";

export interface SupplyOptions {
  cwd: string;
  config: Pick<NightAuditConfig, "mainBranch"> & { scope: Scope };
  /** From `--hours`: the clean commits should last at least this long. */
  hours?: number | undefined;
  /** The fork; `openGit(cwd)` when not given. */
  git?: Git;
}

/** The default `--interval` of `nightaudit replay`. */
export const REPLAY_INTERVAL_MS = 20 * 60_000;
const SUPPLY_TIMEOUT_MS = 120_000;
const HOUR_MS = 3_600_000;
const FIX = "replay with a shorter --interval, or reset the fork to an older upstream commit";

/** What the plan says about the commits that are left. */
export function judgeSupply({ commits }: ReplayPlan, hours: number | undefined): CheckResult {
  const clean = commits.filter(({ pick }) => pick === "clean");
  const inScope = clean.filter(({ files }) => files > 0).length;
  const lasts = clean.length * REPLAY_INTERVAL_MS;
  const detail =
    `${String(commits.length)} left, ${String(inScope)} clean with code in scope; ` +
    `the ${String(clean.length)} clean ones last ${duration(lasts)} at one per 20m`;
  if (commits.length === 0) return { status: "warn", detail: "no commits left to replay", fix: FIX };
  if (inScope === 0) return { status: "warn", detail, fix: FIX };
  if (hours !== undefined && lasts < hours * HOUR_MS) {
    return { status: "warn", detail: `${detail}, less than ${String(hours)} h`, fix: FIX };
  }
  return { status: "ok", detail };
}

/**
 * How many commits the demo fork can still replay. Only for a fork with a replay ledger; otherwise
 * there is no check. Fetches, but writes no ledger entry and pushes nothing.
 */
export function supplyCheck({ cwd, config, hours, git }: SupplyOptions): Check | undefined {
  const ledgerPath = join(cwd, REPLAY_LEDGER_FILE);
  if (!existsSync(ledgerPath)) return undefined;
  return {
    name: "replay supply",
    timeoutMs: SUPPLY_TIMEOUT_MS,
    run: async () => {
      const plan = await planReplay({
        git: git ?? openGit(cwd),
        ledgerPath,
        mainBranch: config.mainBranch,
        source: {},
        scope: config.scope,
      });
      return judgeSupply(plan, hours);
    },
  };
}
