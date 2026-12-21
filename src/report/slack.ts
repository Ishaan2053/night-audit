import type { NightReport, ReportedHotspot, ReportedOpenIssue, ReportedSurvivor, SuspectedBug } from "./build.ts";
import { facts, FIX_KIND, isQuiet, QUIET, triedText, type Fact } from "./content.ts";
import { headline } from "./headline.ts";
import { needsCount, needsYou, placeOf, type WaitingPull } from "./needs.ts";

/** Slack's limits for one message of blocks, from its Block Kit reference. */
export const SLACK_LIMITS = {
  blocks: 50,
  header: 150,
  section: 3000,
  fields: 10,
  field: 2000,
  contextElements: 10,
  text: 4000,
  altText: 2000,
  imageUrl: 3000,
} as const;

/** The most of a text from outside, such as a test name or a reason, before escaping. */
export const MAX_OUTSIDE = 150;
/** The most items of "Needs you"; the rest are counted. */
export const MAX_NEEDS_LINES = 5;

/** `verbatim`: Slack does not turn names and URLs into links by itself. */
export interface MrkdwnText {
  type: "mrkdwn";
  text: string;
  verbatim: true;
}

export interface PlainText {
  type: "plain_text";
  text: string;
}

export type SlackBlock =
  | { type: "header"; text: PlainText }
  | { type: "section"; text: MrkdwnText }
  | { type: "section"; fields: MrkdwnText[] }
  | { type: "context"; elements: MrkdwnText[] }
  | { type: "image"; image_url: string; alt_text: string };

/** The card of the night, where Slack can fetch it without a login. */
export interface SlackImage {
  url: string;
  /** The headline. */
  alt: string;
}

/** `text` is what a notification shows, and what is posted alone when Slack refuses the blocks. */
export interface SlackMessage {
  text: string;
  blocks: SlackBlock[];
}

const NO_LINK = "The report could not be committed. Run `nightaudit report` to see it.";

/** The characters that Slack gives a meaning: without this, a text could mention a whole channel. */
function escape(text: string): string {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

const GRAPHEMES = new Intl.Segmenter("en", { granularity: "grapheme" });

/** Cuts by graphemes, so that no character is cut in half. */
function cut(text: string, max: number): string {
  if (text.length <= max) return text;
  const chars = Array.from(GRAPHEMES.segment(text), ({ segment }) => segment);
  return chars.length > max ? `${chars.slice(0, max - 1).join("")}…` : text;
}

/** Text from outside: one line, no backtick to end the code, short, and only then escaped. */
export function outside(text: string): string {
  const flat = text.replaceAll(/\s+/g, " ").trim().replaceAll("`", "'");
  return escape(cut(flat, MAX_OUTSIDE));
}

function code(text: string): string {
  return `\`${outside(text)}\``;
}

function link(url: string, text: string): string {
  return `<${escape(url)}|${escape(text)}>`;
}

function mrkdwn(text: string): MrkdwnText {
  return { type: "mrkdwn", text, verbatim: true };
}

function bugLine({ sha, file, name, pull }: SuspectedBug): string {
  const see = pull === undefined ? "" : `, see ${link(pull.url, `#${String(pull.number)}`)}`;
  return `• Suspected bug: ${code(`${file}: ${name}`)} fails on ${code(sha)}${see}`;
}

function pullLine({ pull, parked }: WaitingPull): string {
  const { number, url, sha, source, reason } = pull;
  const kind = FIX_KIND[source];
  const why = parked === undefined ? "" : `; parked: ${code(parked)}`;
  return `• Pull request waiting: ${link(url, `#${String(number)}`)} ${kind} for ${code(sha)}: ${code(reason)}${why}`;
}

function parkedLine({ sha, stage, reason }: NightReport["parked"][number]): string {
  return `• Parked: ${code(sha)} ${outside(stage)}: ${code(reason)}`;
}

/** Text of a model, such as `mayBreak`, is shown as code. */
function survivorLine(survivor: ReportedSurvivor): string {
  const { commit, file, line, mayBreak = "" } = survivor;
  return `• Surviving mutant: ${code(`${file}:${String(line)}`)} in ${code(commit)}, may break ${code(mayBreak)}: ${escape(triedText(survivor))}`;
}

function openIssueLine(issue: ReportedOpenIssue): string {
  return `• SonarQube issue still open after its fix: ${link(issue.url, issue.key)} ${code(issue.rule)} at ${code(placeOf(issue))} from ${code(issue.sha)}`;
}

function hotspotLine(hotspot: ReportedHotspot): string {
  const { key, url, rule, sha, vulnerabilityProbability } = hotspot;
  const where = `${code(rule)} at ${code(placeOf(hotspot))} in ${code(sha)}`;
  return `• Security hotspot to review: ${link(url, key)} (${outside(vulnerabilityProbability.toLowerCase())} probability) ${where}`;
}

/** Bugs first, then pull requests, parked commits, survivors, issues and hotspots. Whole lines are dropped to stay within a section. */
function needsBlock(report: NightReport): SlackBlock | undefined {
  const needs = needsYou(report);
  const total = needsCount(needs);
  if (total === 0) return undefined;
  const notes = needs.notes.map((note) => `• ${escape(note)}`);
  const survivors = needs.survivors.map(survivorLine);
  const sonar = [...needs.issues.map(openIssueLine), ...needs.hotspots.map(hotspotLine)];
  const all = [...needs.bugs.map(bugLine), ...needs.pulls.map(pullLine), ...needs.parked.map(parkedLine), ...survivors, ...sonar, ...notes];
  const render = (shown: number): string => {
    const more = total - shown;
    const tail = more > 0 ? [`+${String(more)} more in the report`] : [];
    return ["*Needs you*", ...all.slice(0, shown), ...tail].join("\n");
  };
  let shown = Math.min(MAX_NEEDS_LINES, all.length);
  while (shown > 0 && render(shown).length > SLACK_LIMITS.section) shown -= 1;
  return { type: "section", text: mrkdwn(render(shown)) };
}

function field({ label, value }: Fact): MrkdwnText {
  const text = `*${label}*\n${escape(value)}`;
  return mrkdwn(text.length > SLACK_LIMITS.field ? `*${label}*\n${outside(value)}` : text);
}

function factsBlock(report: NightReport): SlackBlock {
  const { commits, mutants, tests, issues } = facts(report);
  return { type: "section", fields: [commits, mutants, tests, issues].map(field) };
}

function linkText(url: string | undefined): string {
  return url === undefined ? NO_LINK : link(url, "Full report");
}

/** At most Slack's limit, without an entity cut in half. */
function limitText(text: string): string {
  return text.length > SLACK_LIMITS.text ? text.slice(0, SLACK_LIMITS.text).replace(/&[a-z]*$/, "") : text;
}

/** The short text of a notification, with the headline first. */
function shortText(report: NightReport, url: string | undefined): string {
  const title = `*Night Audit, night of ${report.night}*`;
  const last = linkText(url);
  if (isQuiet(report)) return [`${title}: ${QUIET}`, last].join("\n");
  const { commits, mutants, tests, issues, waiting, bugs, parked, budget } = facts(report);
  const lines = [
    escape(headline(report)),
    `${title}: commits audited: ${commits.value}`,
    `Mutants: ${mutants.value}. New tests: ${tests.value}`,
    `SonarQube issues: ${issues.value}`,
    `Needs you: suspected bugs: ${bugs.value}, pull requests waiting: ${waiting.value}, commits parked: ${parked.value}`,
    `Budget used: ${budget.value}`,
    last,
  ];
  return limitText(lines.join("\n"));
}

/**
 * The headline, what needs a person with links, the numbers and a link to the report. With the card,
 * which shows the headline and the numbers, only what needs a person and the link. No buttons: nobody answers.
 */
export function renderSlack(report: NightReport, url: string | undefined, image?: SlackImage): SlackMessage {
  const title = cut(`Night Audit, night of ${report.night}`, SLACK_LIMITS.header);
  const header: SlackBlock = { type: "header", text: { type: "plain_text", text: title } };
  const text = shortText(report, url);
  const top: SlackBlock[] = image === undefined ? [{ type: "section", text: mrkdwn(`*${escape(headline(report))}*`) }] : [imageBlock(image)];
  if (isQuiet(report)) return { text, blocks: [header, ...top, { type: "context", elements: [mrkdwn(linkText(url))] }] };
  const needs = needsBlock(report);
  const numbers = image === undefined ? [factsBlock(report)] : [];
  const time = mrkdwn(`Time used: ${escape(facts(report).time.value)}`);
  const context: SlackBlock = { type: "context", elements: [time, mrkdwn(linkText(url))] };
  return { text, blocks: [header, ...top, ...(needs === undefined ? [] : [needs]), ...numbers, context] };
}

/** `alt_text` is plain text, so it needs no escaping, only Slack's limit. */
function imageBlock({ url, alt }: SlackImage): SlackBlock {
  return { type: "image", image_url: url, alt_text: cut(alt, SLACK_LIMITS.altText) };
}
