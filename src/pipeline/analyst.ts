import type { FileRanges } from "../adapters/types.ts";
import { writeBrief, type AnalystBrief } from "../agents/analyst-brief.ts";
import { createRedactor } from "../report/redact.ts";
import type { SonarHotspot } from "../sonar/hotspots.ts";
import { wantedIssues, type SonarIssue } from "../sonar/issues.ts";
import { describeError } from "./failure.ts";
import { resultOf, type AnalystResult, type PipelineDeps, type StageContext } from "./types.ts";

/** The limit of each wait: for the analysis of `main`, and for CI and the analysis of a pull request. */
export function ciWaitMs({ config }: Pick<PipelineDeps, "config">): number {
  return config.budgets.ciWaitMinutes * 60_000;
}

/**
 * Whether a changed line is outside the tests. Test paths are known from the adapter of the audited
 * repository; without one, every file counts.
 */
function changesSource({ adapters, git }: PipelineDeps, files: readonly FileRanges[]): boolean {
  const adapter = adapters.detect(git.dir);
  return files.some(({ path, ranges }) => ranges.length > 0 && adapter?.isTestPath(path) !== true);
}

/** Asks the Analyst's agent for advice. Undefined when there is nothing to advise on. */
async function askForBrief(
  context: StageContext,
  issues: SonarIssue[],
  files: FileRanges[],
  hotspots: SonarHotspot[],
): Promise<AnalystBrief | undefined> {
  const { deps, sha } = context;
  const { agents, sonarMcp, config, log } = deps;
  if (agents === undefined) return undefined;
  if (issues.length === 0 && !changesSource(deps, files)) return undefined;
  const brief = await writeBrief({
    agents,
    openMcp: sonarMcp,
    commit: sha,
    projectKey: config.sonar.projectKey,
    branch: config.mainBranch,
    issues,
    files,
    hotspots,
  });
  const { source, reason } = brief.use;
  // Advice only: without it, the fixed rules decide and the commit goes on.
  if (source === "rules") log(`analyst: no brief from the model, the fixed rules decide: ${reason ?? "no reason given"}`);
  else if (reason !== undefined) log(`analyst: brief ${reason}`);
  return brief;
}

/**
 * The hotspots on the lines of the commit. They are only for a person, so without an answer the commit
 * goes on with none.
 */
async function readHotspots({ sonar, log, redact = createRedactor() }: PipelineDeps, files: FileRanges[]): Promise<SonarHotspot[]> {
  try {
    return await sonar.newHotspots(files);
  } catch (error) {
    log(`analyst: no security hotspots: ${redact(describeError(error))}`);
    return [];
  }
}

/** Asks SonarQube for the issues and hotspots on the lines of the commit, and an agent for advice on them. */
export async function analystStage(context: StageContext): Promise<AnalystResult> {
  const { config, sonar } = context.deps;
  const { base, files } = resultOf(context, "intake");
  if (files.length === 0) return { issues: [] };
  const target = { branch: config.mainBranch };
  // The line numbers in `files` are those of `base`.
  await sonar.waitForAnalysis(target, base, ciWaitMs(context.deps));
  const all = await sonar.newIssues(target, files);
  const issues = wantedIssues(all, config.sonar);
  const leftOut = all.length - issues.length;
  // Only on `main`: the hotspot search has no pull requests.
  const hotspots = await readHotspots(context.deps, files);
  const brief = await askForBrief(context, issues, files, hotspots);
  const found = { issues, ...(leftOut > 0 && { leftOut }), ...(hotspots.length > 0 && { hotspots }) };
  return brief === undefined ? found : { ...found, brief, agents: [brief.use] };
}
