import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { runLogPath } from "../heartbeat/heartbeat.ts";
import { commitOnce, type CommitDeps } from "./publish.ts";

/** Effect `<night>:reporter:runlog-<hash of the text>`: a log that became longer is committed again. */
async function commitRunLog(deps: CommitDeps, night: string): Promise<void> {
  const path = runLogPath(deps.config.report.markdownDir, night);
  const file = join(deps.git.dir, path);
  if (!existsSync(file)) return;
  // Secrets were removed when the heartbeat wrote it.
  await commitOnce(deps, { night, effect: "runlog", path, text: readFileSync(file, "utf8") });
}

/**
 * Commits the run logs of these nights, oldest first; a night without one is skipped. Never throws:
 * the audit is worth more than its log, so all problems together are one warning.
 */
export async function publishRunLogs(deps: CommitDeps, nights: readonly string[]): Promise<void> {
  const problems: string[] = [];
  for (const night of [...new Set(nights)].sort((a, b) => a.localeCompare(b))) {
    try {
      await commitRunLog(deps, night);
    } catch (error) {
      problems.push(`${night}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  if (problems.length > 0) deps.log(`warning: could not commit the run log of ${problems.join("; ")}`);
}
