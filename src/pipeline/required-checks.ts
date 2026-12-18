import { overallState, type PullRequestChecks } from "../git/github.ts";

/** The names in `required` that GitHub does not show among `checks`, each once. */
export function missingChecks(checks: PullRequestChecks, required: readonly string[]): string[] {
  const shown = new Set(checks.checks.map(({ name }) => name));
  return [...new Set(required)].filter((name) => !shown.has(name));
}

/**
 * The checks that count for the merge. With an empty `required`, every check, unchanged. Otherwise only
 * the checks whose name is in `required`, compared exactly; every entry of such a name counts, since a
 * matrix can repeat one. A required check that GitHub does not show yet is pending, never passed; one
 * that was skipped stays skipped, so required checks that were all skipped are `no-run`.
 */
export function relevantChecks(checks: PullRequestChecks, required: readonly string[]): PullRequestChecks {
  if (required.length === 0) return checks;
  const kept = checks.checks.filter(({ name }) => required.includes(name));
  const missing = missingChecks(checks, required).map((name) => ({ name, state: "pending" as const }));
  const relevant = [...kept, ...missing];
  return { headSha: checks.headSha, state: overallState(relevant.map(({ state }) => state)), checks: relevant };
}
