import { createHash } from "node:crypto";
import type { Clock } from "../clock.ts";
import type { Secrets } from "../config/load.ts";
import type { NightAuditConfig } from "../config/schema.ts";
import type { Git } from "../git/command.ts";
import type { LedgerEntry } from "../ledger/entries.ts";
import type { Ledger } from "../ledger/ledger.ts";
import { retryRemote } from "../pipeline/remote-retry.ts";
import { buildReport, type NightReport } from "./build.ts";
import type { RenderOptions } from "./content.ts";
import { reportCommitter, reportPath, writeReportFile, type CommittedReport, type ReportFile } from "./files.ts";
import { renderHtml } from "./html.ts";
import { renderMarkdown } from "./markdown.ts";
import { finishedCommits, nightOf } from "./night.ts";
import { renderSlack } from "./slack.ts";
import { buildTrends } from "./trends.ts";
import { postToSlack, type SlackResult } from "./webhook.ts";

export interface PublishDeps {
  config: NightAuditConfig;
  secrets: Secrets;
  git: Git;
  ledger: Ledger;
  clock: Clock;
  log: (line: string) => void;
  /** For tests. */
  send?: typeof fetch | undefined;
}

/** What a commit to `main` needs. */
export type CommitDeps = Omit<PublishDeps, "secrets" | "send">;

/** The effects of a night have keys `night-<date>:reporter:<effect>`. */
function reporterKey(night: string): `${string}:${string}` {
  return `night-${night}:reporter`;
}

/**
 * The nights with a commit that finished after their last report, oldest first. More than one when
 * a run passed noon or was killed before it reported.
 */
export function unreportedNights(entries: readonly LedgerEntry[]): string[] {
  const lastReport = (night: string): number =>
    entries.findLastIndex(
      (entry) => entry.type === "effect" && entry.state === "done" && entry.key.startsWith(`${reporterKey(night)}:report-`),
    );
  const open = [...finishedCommits(entries).values()].filter(({ night, index }) => index > lastReport(night));
  return [...new Set(open.map(({ night }) => night))].sort((a, b) => a.localeCompare(b));
}

/** The unreported nights. Without any, the night of `now`, whose report says that nothing was merged. */
export function nightsToReport(entries: readonly LedgerEntry[], now: Date): string[] {
  const nights = unreportedNights(entries);
  return nights.length > 0 ? nights : [nightOf(now)];
}

function linkTo({ repo, mainBranch }: NightAuditConfig, path: string): string {
  return `https://github.com/${repo}/blob/${encodeURI(`${mainBranch}/${path}`)}`;
}

const COMMIT_NAMES = { report: "report", runlog: "run log" } as const;

export interface NightCommit {
  night: string;
  effect: keyof typeof COMMIT_NAMES;
  /** Relative to the repository. */
  path: string;
  text: string;
  /** More files for the same commit. They do not decide whether it was made. */
  others?: readonly ReportFile[];
}

/**
 * Commits a text of the night to `main`, unless the same text was committed before.
 *
 * Effect `<night>:reporter:<effect>-<hash of the text>`. Returns the link to the file.
 */
export async function commitOnce(deps: CommitDeps, { night, effect, path, text, others = [] }: NightCommit): Promise<string> {
  const { config, git, ledger, log } = deps;
  const link = linkTo(config, path);
  const hash = createHash("sha256").update(text).digest("hex").slice(0, 12);
  const key = `${reporterKey(night)}:${effect}-${hash}` as const;
  if (ledger.effectStatus(key).state === "done") return link;
  const name = COMMIT_NAMES[effect];
  const files = [{ path, content: text }, ...others];
  const committer = reportCommitter(git, config.mainBranch, files, `docs: Night Audit ${name} ${night}`);
  await retryRemote(deps, () =>
    ledger.once<CommittedReport>(key, committer.commit, async () => {
      const result = await committer.find();
      return result === undefined ? { happened: false } : { happened: true, result };
    }),
  );
  log(`${name} committed: ${link}`);
  return link;
}

/** A night that gets more commits later has another text, so it is committed again. Returns the link to the report. */
function commitMarkdown(deps: PublishDeps, report: NightReport, options: RenderOptions, others: readonly ReportFile[]): Promise<string> {
  const path = reportPath(deps.config.report.markdownDir, report.night, "md");
  return commitOnce(deps, { night: report.night, effect: "report", path, text: renderMarkdown(report, options), others });
}

/** How often Slack certainly did not get the message of the night. Each such try has its own effect key. */
function refusedPosts({ ledger }: PublishDeps, night: string): number {
  const prefix = `${reporterKey(night)}:slack-`;
  return ledger.entries().filter((entry) => {
    if (entry.type !== "effect" || entry.state !== "done" || !entry.key.startsWith(prefix)) return false;
    // Only `notifySlack` records these keys.
    return !(entry.result as SlackResult).posted;
  }).length;
}

/** Effect `<night>:reporter:slack-<try>`. Once a message may have been posted, there is no other. */
async function notifySlack(deps: PublishDeps, report: NightReport, link: string | undefined): Promise<void> {
  const { config, secrets, ledger, log } = deps;
  const { slackWebhook } = secrets;
  const { slackWebhookEnv } = config.report;
  if (slackWebhook === undefined) return;
  const key = `${reporterKey(report.night)}:slack-${String(refusedPosts(deps, report.night) + 1)}` as const;
  if (ledger.effectStatus(key).state === "done") return;
  const result = await ledger.once<SlackResult>(
    key,
    () => postToSlack(slackWebhook, renderSlack(report, link), deps),
    () => {
      // A webhook cannot be asked what it posted. A missing message is better than two.
      throw new Error("an earlier try was interrupted and may have posted the message, so it is not sent again");
    },
  );
  if (!result.posted) throw new Error(`${result.problem} (webhook from ${slackWebhookEnv})`);
  log("Slack message posted");
}

async function publishNight(deps: PublishDeps, night: string): Promise<string[]> {
  const { config, git, ledger, secrets } = deps;
  const known = Object.values(secrets) as (string | undefined)[];
  const report = buildReport(ledger.entries(), night, known);
  // Only the ledger up to this night, so the same night keeps the same text and effect key.
  const options: RenderOptions = { trends: buildTrends(ledger.entries(), night, known) };
  const problems: string[] = [];
  const attempt = async <T>(what: string, work: () => T | Promise<T>): Promise<T | undefined> => {
    try {
      return await work();
    } catch (error) {
      problems.push(`${what} of ${night}: ${error instanceof Error ? error.message : String(error)}`);
      return undefined;
    }
  };
  const others: ReportFile[] = [];
  if (config.report.html) {
    await attempt("HTML report", () => {
      const page = { path: reportPath(config.report.markdownDir, night, "html"), content: renderHtml(report, options) };
      // First, so that a page that cannot be written to the checkout is still committed.
      others.push(page);
      writeReportFile(git.dir, page.path, page.content);
    });
  }
  const link = await attempt("report", () => commitMarkdown(deps, report, options, others));
  await attempt("Slack message", () => notifySlack(deps, report, link));
  return problems;
}

/**
 * Publishes what the ledger has and was not reported yet. Safe to call again after a kill. A
 * problem with one output does not stop the others; all of them are in the error at the end.
 */
export async function publishReports(deps: PublishDeps): Promise<void> {
  const problems: string[] = [];
  for (const night of nightsToReport(deps.ledger.entries(), deps.clock.now())) {
    problems.push(...(await publishNight(deps, night)));
  }
  if (problems.length > 0) throw new Error(problems.join("; "));
}
