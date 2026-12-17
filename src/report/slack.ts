import type { NightReport } from "./build.ts";
import { facts, isQuiet, QUIET } from "./content.ts";

/** The characters that Slack gives a meaning: without this, a text could mention a whole channel. */
function escape(text: string): string {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

/** Five lines and a link. Without a link, it says how to get the report. */
export function renderSlack(report: NightReport, link: string | undefined): string {
  const title = `*Night Audit, night of ${report.night}*`;
  const last = link === undefined ? "The report could not be committed. Run `nightaudit report` to see it." : `<${escape(link)}|Full report>`;
  if (isQuiet(report)) return [`${title}: ${QUIET}`, last].join("\n");
  const { commits, mutants, tests, issues, waiting, bugs, parked, budget } = facts(report);
  return [
    `${title}: commits audited: ${commits.value}`,
    `Mutants: ${mutants.value}. New tests: ${tests.value}`,
    `SonarQube issues: ${issues.value}`,
    `Needs you: suspected bugs: ${bugs.value}, pull requests waiting: ${waiting.value}, commits parked: ${parked.value}`,
    `Budget used: ${budget.value}`,
    last,
  ].join("\n");
}
