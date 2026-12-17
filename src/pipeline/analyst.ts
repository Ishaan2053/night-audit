import { resultOf, type AnalystResult, type StageContext } from "./types.ts";

/** For the analysis of `main`, and for CI and the analysis of a pull request. */
export const CI_TIMEOUT_MS = 30 * 60_000;

/** Asks SonarQube for the issues on the lines of the commit. */
export async function analystStage(context: StageContext): Promise<AnalystResult> {
  const { config, sonar } = context.deps;
  const { base, files } = resultOf(context, "intake");
  if (files.length === 0) return { issues: [] };
  const target = { branch: config.mainBranch };
  // The line numbers in `files` are those of `base`.
  await sonar.waitForAnalysis(target, base, CI_TIMEOUT_MS);
  return { issues: await sonar.newIssues(target, files) };
}
