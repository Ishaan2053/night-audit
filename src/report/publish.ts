import { createHash } from "node:crypto";
import { posix } from "node:path";
import type { Clock } from "../clock.ts";
import type { Secrets } from "../config/load.ts";
import type { NightAuditConfig } from "../config/schema.ts";
import type { Git } from "../git/command.ts";
import type { Gh } from "../git/github.ts";
import type { LedgerEntry } from "../ledger/entries.ts";
import type { Ledger } from "../ledger/ledger.ts";
import { retryRemote } from "../pipeline/remote-retry.ts";
import { buildReport, slackKeyPrefix, type NightReport } from "./build.ts";
import { cardAlt, renderCardSvg } from "./card.ts";
import type { RenderOptions } from "./content.ts";
import { readReportContext } from "./context.ts";
import { reportCommitter, reportPath, writeReportFile, type CommittedReport, type ReportFile } from "./files.ts";
import { renderHtml } from "./html.ts";
import { renderMarkdown } from "./markdown.ts";
import { needsCount, needsYou } from "./needs.ts";
import { finishedCommits, nightOf } from "./night.ts";
import { svgToPng, type SvgToPng } from "./png.ts";
import { renderSlack, SLACK_LIMITS, type SlackImage } from "./slack.ts";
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
  /** Draws the card. The real one by default. */
  toPng?: SvgToPng | undefined;
  /** Asks whether the repository is public. Without it, the card is not posted to Slack. */
  gh?: Gh | undefined;
  /** Shown in the report, such as that this is a demo. */
  notice?: string | undefined;
  /** What made the report, from `formatProvenance`. Its last line; not in Slack. */
  provenance?: string | undefined;
  /** Where links to the repository point. `https://github.com/<repo>` by default. */
  repoUrl?: string | undefined;
}

/** What a commit to `report.branch` needs. */
export type CommitDeps = Omit<PublishDeps, "secrets" | "send" | "toPng" | "gh" | "notice" | "provenance">;

/** Where a text of the night was committed. */
export interface Committed {
  link: string;
  /** The SHA of the commit. */
  commit: string;
}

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

/** The page of the repository, from `repoUrl` or else from `config.repo` on GitHub. */
export function repoPage({ config, repoUrl }: Pick<PublishDeps, "config" | "repoUrl">): string {
  return (repoUrl ?? `https://github.com/${config.repo}`).replace(/\/+$/, "");
}

function linkTo(deps: CommitDeps, path: string): string {
  return `${repoPage(deps)}/blob/${encodeURI(`${deps.config.report.branch}/${path}`)}`;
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
 * Commits a text of the night to `report.branch`, unless the same text was committed there before.
 *
 * Effect `<night>:reporter:<effect>-<hash of the text>`: only the text, since the other files, such
 * as a PNG, can differ in bytes between machines. A branch other than `mainBranch` is hashed too, so
 * that after a change of the setting the link has its file. Returns the link to the file and the commit.
 */
export async function commitOnce(deps: CommitDeps, { night, effect, path, text, others = [] }: NightCommit): Promise<Committed> {
  const { config, git, ledger, log } = deps;
  const link = linkTo(deps, path);
  const { mainBranch } = config;
  const { branch } = config.report;
  const hashed = branch === mainBranch ? text : `${branch}\n${text}`;
  const hash = createHash("sha256").update(hashed).digest("hex").slice(0, 12);
  const key = `${reporterKey(night)}:${effect}-${hash}` as const;
  const status = ledger.effectStatus(key);
  // Only `commitOnce` records these keys.
  if (status.state === "done") return { link, commit: (status.result as CommittedReport).commit };
  const name = COMMIT_NAMES[effect];
  const files = [{ path, content: text }, ...others];
  const committer = reportCommitter(git, { branch, mainBranch }, files, `docs: Night Audit ${name} ${night}`);
  const { commit } = await retryRemote(deps, () =>
    ledger.once<CommittedReport>(key, committer.commit, async () => {
      const result = await committer.find();
      return result === undefined ? { happened: false } : { happened: true, result };
    }),
  );
  log(`${name} committed: ${link}`);
  return { link, commit };
}

/** A night that gets more commits later has another text, so it is committed again. */
function commitMarkdown(deps: PublishDeps, report: NightReport, options: RenderOptions, others: readonly ReportFile[]): Promise<Committed> {
  const path = reportPath(deps.config.report.markdownDir, report.night, "md");
  return commitOnce(deps, { night: report.night, effect: "report", path, text: renderMarkdown(report, options), others });
}

/** The card of the night as a file to commit, or undefined. A missing card is never an error: the reason is one line of output. */
async function drawCard({ config, log, toPng = svgToPng }: PublishDeps, report: NightReport): Promise<ReportFile | undefined> {
  if (!config.report.image) return undefined;
  try {
    const png = await toPng(renderCardSvg(report), log);
    return png === undefined ? undefined : { path: reportPath(config.report.markdownDir, report.night, "png"), content: png };
  } catch (error) {
    log(`no card was made: ${error instanceof Error ? error.message : String(error)}`);
    return undefined;
  }
}

/** Whether `gh` says that the repository is public. Any problem counts as not public. */
async function isPublic(gh: Gh, repo: string): Promise<boolean> {
  try {
    const { visibility } = JSON.parse(await gh(["repo", "view", repo, "--json", "visibility"])) as { visibility?: unknown };
    return visibility === "PUBLIC";
  } catch {
    return false;
  }
}

/** The URL of a file in one commit. Not of the branch: GitHub caches those. */
export function rawUrl(repo: string, commit: string, path: string): string {
  const parts = [...repo.split("/"), commit, ...path.split("/").filter((part) => part !== "" && part !== ".")];
  return `https://raw.githubusercontent.com/${parts.map(encodeURIComponent).join("/")}`;
}

/** The committed card for Slack, but only for a public repository: Slack cannot log in to fetch it. */
async function slackImage(deps: PublishDeps, report: NightReport, card: ReportFile | undefined, committed: Committed | undefined): Promise<SlackImage | undefined> {
  const { config, gh } = deps;
  if (card === undefined || committed === undefined || gh === undefined) return undefined;
  if (!(await isPublic(gh, config.repo))) return undefined;
  const url = rawUrl(config.repo, committed.commit, card.path);
  return url.length > SLACK_LIMITS.imageUrl ? undefined : { url, alt: cardAlt(report) };
}

/** How often Slack certainly did not get the message of the night. Each such try has its own effect key. */
function refusedPosts({ ledger }: PublishDeps, night: string): number {
  const prefix = slackKeyPrefix(night);
  return ledger.entries().filter((entry) => {
    if (entry.type !== "effect" || entry.state !== "done" || !entry.key.startsWith(prefix)) return false;
    // Only `notifySlack` records these keys.
    return !(entry.result as SlackResult).posted;
  }).length;
}

/** Whether `report.slackWhen` wants a message. Without a link the report was not committed, so nobody would find it. */
function wantsSlack({ config }: PublishDeps, report: NightReport, link: string | undefined): boolean {
  return config.report.slackWhen === "always" || link === undefined || needsCount(needsYou(report)) > 0;
}

/**
 * Effect `<night>:reporter:slack-<try>`. Once a message may have been posted, there is no other: an
 * interrupted try is settled as posted but uncertain, which the report shows under "Needs you".
 * A message that `report.slackWhen` holds back records no effect, so a later report can still post it.
 */
async function notifySlack(deps: PublishDeps, report: NightReport, link: string | undefined, image: () => Promise<SlackImage | undefined>): Promise<void> {
  const { config, secrets, ledger, log } = deps;
  const { slackWebhook } = secrets;
  const { slackWebhookEnv } = config.report;
  if (slackWebhook === undefined) return;
  const key = `${slackKeyPrefix(report.night)}${String(refusedPosts(deps, report.night) + 1)}` as const;
  if (ledger.effectStatus(key).state === "done") return;
  if (!wantsSlack(deps, report, link)) {
    log("Slack: nothing needs you, no message (report.slackWhen)");
    return;
  }
  const result = await ledger.once<SlackResult>(
    key,
    async () => postToSlack(slackWebhook, renderSlack(report, link, await image()), deps),
    () => {
      // A webhook cannot be asked what it posted. A missing message is better than two.
      return { happened: true, result: { posted: true, uncertain: true } };
    },
  );
  if (!result.posted) throw new Error(`${result.problem} (webhook from ${slackWebhookEnv})`);
  log(result.uncertain === true ? "Slack: an earlier try was interrupted and may have posted; not sent again" : "Slack message posted");
}

async function publishNight(deps: PublishDeps, night: string): Promise<string[]> {
  const { config, git, ledger, secrets } = deps;
  const known = Object.values(secrets) as (string | undefined)[];
  const report = buildReport(ledger.entries(), night, known, await readReportContext(git, night));
  // Only the ledger up to this night, so the same night keeps the same text and effect key.
  const options: RenderOptions = {
    trends: buildTrends(ledger.entries(), night, known),
    ...(deps.notice !== undefined && { notice: deps.notice }),
    ...(deps.provenance !== undefined && { provenance: deps.provenance }),
  };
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
  // Before the Markdown, which links to it.
  const card = await drawCard(deps, report);
  if (card !== undefined) others.push(card);
  const withCard: RenderOptions = card === undefined ? options : { ...options, card: posix.basename(card.path) };
  const committed = await attempt("report", () => commitMarkdown(deps, report, withCard, others));
  const image = (): Promise<SlackImage | undefined> => slackImage(deps, report, card, committed);
  await attempt("Slack message", () => notifySlack(deps, report, committed?.link, image));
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
