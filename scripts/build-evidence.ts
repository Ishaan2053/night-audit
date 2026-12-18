/**
 * Writes docs/EVIDENCE.md from GitHub's own data: how Tirion built this repository under SonarQube checks
 * and what it repaired when the quality gate stopped a commit. It only reads. Run: `pnpm evidence`.
 */
import { readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ghCli, type Gh } from "../src/git/github.ts";

const PR_LIMIT = 300;
const CI_CHECK = "check";
const GATE_CHECK = "SonarCloud Code Analysis";
const FETCH_TIMEOUT_MS = 15_000;
const TICKET = /^(T\d+): /;
const SESSION = /Session: (sess_[0-9A-Za-z]+)/;
const UNREADABLE = "could not be read";

/** One row of docs/BUILD_LOG.md. */
export interface LogEntry {
  session: string;
  runs: number;
}

/** The outcome of one check on one commit; `missing` when the check never ran on it. */
export type CheckOutcome = "passed" | "failed" | "pending" | "missing";

export interface CheckResult {
  outcome: CheckOutcome;
  url?: string;
  /** Only for a failed quality gate. */
  condition?: string;
}

export interface CommitEvidence {
  sha: string;
  session?: string;
  ci: CheckResult;
  gate: CheckResult;
}

export interface PullEvidence {
  number: number;
  title: string;
  state: string;
  url: string;
  mergedAt: string | null;
  additions: number;
  deletions: number;
  /** Oldest first. */
  commits: CommitEvidence[];
}

export interface EvidenceData {
  repo: string;
  /** ISO time the data was read. */
  readAt: string;
  /** `passed`, `failed`, another status in lower case, or `could not be read`. */
  mainGate: string;
  log: Map<string, LogEntry>;
  pulls: PullEvidence[];
}

interface ListedPull {
  number: number;
  title: string;
  state: string;
  url: string;
  mergedAt: string | null;
  additions: number;
  deletions: number;
}

interface CheckRun {
  name: string;
  conclusion: string | null;
  html_url: string | null;
  completed_at: string | null;
  output: { title: string | null; summary: string | null } | null;
}

/** Ticket rows of the build log, by ticket id. Later rows of the same ticket win. */
export function parseBuildLog(markdown: string): Map<string, LogEntry> {
  const entries = new Map<string, LogEntry>();
  for (const line of markdown.split("\n")) {
    const cells = line.split("|").map((cell) => cell.trim());
    const [, ticket = "", , , session = "", runs = ""] = cells;
    if (/^T\d+$/.test(ticket) && /^sess_/.test(session)) {
      entries.set(ticket, { session, runs: Number.parseInt(runs, 10) || 1 });
    }
  }
  return entries;
}

/** The link texts after `Failed conditions` in a SonarQube check summary, without URLs and images. */
export function failedCondition(summary: string | null | undefined): string {
  const start = summary?.indexOf("Failed conditions") ?? -1;
  if (summary === null || summary === undefined || start < 0) return "see the pull request";
  const section = summary.slice(start).split(/\[See analysis details|\n##/)[0] ?? "";
  const texts = [...section.replace(/!\[[^\]]*\]\([^)]*\)/g, "").matchAll(/\[([^\]]+)\]\([^)]*\)/g)].map(
    (match) => (match[1] ?? "").trim(),
  );
  return texts.length === 0 ? "see the pull request" : texts.join("; ");
}

function outcomeOf(conclusion: string | null): CheckOutcome {
  if (conclusion === null) return "pending";
  return ["success", "neutral", "skipped"].includes(conclusion) ? "passed" : "failed";
}

/** The latest run of a check by name; `missing` without one. */
export function checkResult(runs: readonly CheckRun[], name: string): CheckResult {
  const latest = runs
    .filter((run) => run.name === name)
    .sort((a, b) => (a.completed_at ?? "9").localeCompare(b.completed_at ?? "9"))
    .at(-1);
  if (latest === undefined) return { outcome: "missing" };
  const outcome = outcomeOf(latest.conclusion);
  return {
    outcome,
    ...(latest.html_url !== null && { url: latest.html_url }),
    ...(outcome === "failed" && name === GATE_CHECK && { condition: failedCondition(latest.output?.summary) }),
  };
}

async function readCommit(gh: Gh, repo: string, oid: string, messageBody: string): Promise<CommitEvidence> {
  const { check_runs: runs } = JSON.parse(
    await gh(["api", `repos/${repo}/commits/${oid}/check-runs?per_page=100`]),
  ) as { check_runs: CheckRun[] };
  const session = SESSION.exec(messageBody)?.[1];
  return { sha: oid, ...(session !== undefined && { session }), ci: checkResult(runs, CI_CHECK), gate: checkResult(runs, GATE_CHECK) };
}

async function readPull(gh: Gh, repo: string, pull: ListedPull): Promise<PullEvidence> {
  const view = JSON.parse(
    await gh(["pr", "view", String(pull.number), "--json", "commits", "--repo", repo]),
  ) as { commits: { oid: string; messageBody: string }[] };
  const commits: CommitEvidence[] = [];
  for (const { oid, messageBody } of view.commits) {
    commits.push(await readCommit(gh, repo, oid, messageBody));
  }
  const { number, title, state, url, mergedAt, additions, deletions } = pull;
  return { number, title, state, url, mergedAt, additions, deletions, commits };
}

/** The SonarQube project key from `sonar-project.properties`, read at run time. */
export function projectKeyOf(properties: string): string | undefined {
  return /^\s*sonar\.projectKey\s*=\s*(\S+)\s*$/m.exec(properties)?.[1];
}

/** The quality gate of `main`, read without a token. Never throws. */
export async function readMainGate(fetchFn: typeof fetch, root: string): Promise<string> {
  try {
    const key = projectKeyOf(await readFile(join(root, "sonar-project.properties"), "utf8"));
    if (key === undefined) return UNREADABLE;
    const url = new URL("https://sonarcloud.io/api/qualitygates/project_status");
    url.searchParams.set("projectKey", key);
    url.searchParams.set("branch", "main");
    const response = await fetchFn(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
    if (!response.ok) return UNREADABLE;
    const status = ((await response.json()) as { projectStatus?: { status?: unknown } }).projectStatus?.status;
    if (typeof status !== "string") return UNREADABLE;
    return { OK: "passed", ERROR: "failed" }[status] ?? status.toLowerCase();
  } catch {
    return UNREADABLE;
  }
}

async function readLog(root: string): Promise<Map<string, LogEntry>> {
  try {
    return parseBuildLog(await readFile(join(root, "docs", "BUILD_LOG.md"), "utf8"));
  } catch {
    return new Map();
  }
}

/** Reads everything for the page, one call at a time. A gh error is thrown. */
export async function collectEvidence(
  gh: Gh,
  fetchFn: typeof fetch,
  root = process.cwd(),
  now: () => Date = () => new Date(),
): Promise<EvidenceData> {
  const { nameWithOwner: repo } = JSON.parse(await gh(["repo", "view", "--json", "nameWithOwner"])) as {
    nameWithOwner: string;
  };
  const fields = "number,title,state,url,mergedAt,additions,deletions";
  const listed = JSON.parse(
    await gh(["pr", "list", "--state", "all", "--limit", String(PR_LIMIT), "--json", fields, "--repo", repo]),
  ) as ListedPull[];
  if (listed.length >= PR_LIMIT) {
    throw new Error(`gh pr list returned ${String(listed.length)} pull requests; the list may be cut`);
  }
  const pulls: PullEvidence[] = [];
  for (const pull of [...listed].sort((a, b) => a.number - b.number)) {
    pulls.push(await readPull(gh, repo, pull));
  }
  const mainGate = await readMainGate(fetchFn, root);
  return { repo, readAt: now().toISOString(), mainGate, log: await readLog(root), pulls };
}

interface Stop {
  pull: PullEvidence;
  commit: CommitEvidence;
  repair: CommitEvidence | undefined;
}

function cell(text: string): string {
  return text.replace(/\s+/g, " ").replace(/\|/g, "\\|");
}

function ticketOf(pull: PullEvidence): string | undefined {
  return TICKET.exec(pull.title)?.[1];
}

function utc(iso: string): string {
  return iso.slice(0, 16).replace("T", " ");
}

function plural(count: number, word: string): string {
  return `${String(count)} ${word}${count === 1 ? "" : "s"}`;
}

function commitLink(repo: string, commit: CommitEvidence): string {
  return `[\`${commit.sha.slice(0, 7)}\`](https://github.com/${repo}/commit/${commit.sha})`;
}

function pullLink(pull: PullEvidence): string {
  return `[#${String(pull.number)}](${pull.url})`;
}

function checkText(result: CheckResult | undefined): string {
  if (result === undefined || result.outcome === "missing") return "not set up yet";
  return result.url === undefined ? result.outcome : `[${result.outcome}](${result.url})`;
}

/** Commits stopped by the quality gate, with the first later commit of the same pull request that passed it. */
function gateStops(pulls: readonly PullEvidence[]): Stop[] {
  return pulls.flatMap((pull) =>
    pull.commits.flatMap((commit, index) =>
      commit.gate.outcome === "failed"
        ? [{ pull, commit, repair: pull.commits.slice(index + 1).find((later) => later.gate.outcome === "passed") }]
        : [],
    ),
  );
}

function sessionText(pull: PullEvidence, log: LogEntry | undefined): string {
  const fromCommits = [...new Set(pull.commits.flatMap((commit) => (commit.session === undefined ? [] : [commit.session])))];
  const all = new Set([...(log === undefined ? [] : [log.session]), ...fromCommits]);
  if (all.size === 0) return "–";
  if (all.size === 1) return `\`${[...all][0] ?? ""}\``;
  const parts = [
    ...(log === undefined ? [] : [`log \`${log.session}\``]),
    ...(fromCommits.length === 0 ? [] : [`commit ${fromCommits.map((session) => `\`${session}\``).join(", ")}`]),
  ];
  return parts.join("; ");
}

function gateText(pull: PullEvidence): string {
  const text = checkText(pull.commits.at(-1)?.gate);
  const stops = pull.commits.filter((commit) => commit.gate.outcome === "failed").length;
  return stops === 0 || pull.commits.at(-1)?.gate.outcome === "failed" ? text : `${text} after ${plural(stops, "stop")}`;
}

function mergedText(pull: PullEvidence): string {
  return pull.mergedAt === null ? pull.state.toLowerCase() : utc(pull.mergedAt);
}

function ticketRow(data: EvidenceData, pull: PullEvidence, ticket: string): string {
  const log = data.log.get(ticket);
  return `| ${[
    ticket,
    sessionText(pull, log),
    log === undefined ? "–" : String(log.runs),
    pullLink(pull),
    checkText(pull.commits.at(-1)?.ci),
    gateText(pull),
    `+${String(pull.additions)} −${String(pull.deletions)}`,
    mergedText(pull),
  ].join(" | ")} |`;
}

function totals(data: EvidenceData, stops: readonly Stop[]): string {
  const tickets = data.pulls.filter((pull) => ticketOf(pull) !== undefined).length;
  const merged = data.pulls.filter((pull) => pull.mergedAt !== null).length;
  const repaired = stops.filter((stop) => stop.repair !== undefined).length;
  return (
    `${plural(data.pulls.length, "pull request")}, ${String(tickets)} of them for a ticket, ${String(merged)} merged; ` +
    `the quality gate stopped ${plural(stops.length, "commit")}, and ${String(repaired)} of them were repaired in the same pull request.`
  );
}

function stopsSection(data: EvidenceData, stops: readonly Stop[]): string[] {
  if (stops.length === 0) return ["No commit was stopped by the quality gate."];
  return [
    "| Ticket | Commit | Failed condition | Repairing commit |",
    "|---|---|---|---|",
    ...stops.map(
      ({ pull, commit, repair }) =>
        `| ${[
          ticketOf(pull) ?? pullLink(pull),
          commitLink(data.repo, commit),
          cell(commit.gate.condition ?? "see the pull request"),
          repair === undefined ? "none" : commitLink(data.repo, repair),
        ].join(" | ")} |`,
    ),
  ];
}

function otherSection(pulls: readonly PullEvidence[]): string[] {
  if (pulls.length === 0) return ["None."];
  return pulls.map(
    (pull) =>
      `- ${pullLink(pull)} ${cell(pull.title)}: ${pull.mergedAt === null ? pull.state.toLowerCase() : `merged ${utc(pull.mergedAt)} UTC`}, ` +
      `+${String(pull.additions)} −${String(pull.deletions)}`,
  );
}

/** The page. It names no author, no e-mail address and no SonarQube project key, and links only to GitHub. */
export function renderEvidence(data: EvidenceData): string {
  const stops = gateStops(data.pulls);
  const tickets = data.pulls.flatMap((pull) => {
    const ticket = ticketOf(pull);
    return ticket === undefined ? [] : [ticketRow(data, pull, ticket)];
  });
  return [
    "# Build evidence",
    "",
    `Generated by \`pnpm evidence\` (\`scripts/build-evidence.ts\`) from GitHub's data for [${data.repo}](https://github.com/${data.repo}) ` +
      `on ${utc(data.readAt)} UTC. Sessions and runs come from [BUILD_LOG.md](BUILD_LOG.md) and the commit messages.`,
    "",
    totals(data, stops),
    "",
    `Quality gate of \`main\` on SonarQube Cloud: **${data.mainGate}** (read ${utc(data.readAt)} UTC).`,
    "",
    "## Stopped by the quality gate",
    "",
    ...stopsSection(data, stops),
    "",
    "## Tickets",
    "",
    "CI is the `check` workflow, the quality gate is the `SonarCloud Code Analysis` check, both on the last commit " +
      "of the pull request. `not set up yet` means the check did not exist then.",
    "",
    "| Ticket | Tirion session | Runs | Pull request | CI | Quality gate | Lines | Merged (UTC) |",
    "|---|---|---|---|---|---|---|---|",
    ...tickets,
    "",
    "## Other pull requests",
    "",
    ...otherSection(data.pulls.filter((pull) => ticketOf(pull) === undefined)),
    "",
  ].join("\n");
}

export interface EvidenceOptions {
  gh: Gh;
  fetch: typeof fetch;
  root: string;
  now?: () => Date;
  log: (line: string) => void;
}

/** Writes docs/EVIDENCE.md atomically. Returns the exit code: 1 on any error, leaving the old file as it was. */
export async function runEvidence(options: EvidenceOptions): Promise<number> {
  const target = join(options.root, "docs", "EVIDENCE.md");
  const temporary = `${target}.${String(process.pid)}.tmp`;
  try {
    const data = await collectEvidence(options.gh, options.fetch, options.root, options.now);
    await writeFile(temporary, renderEvidence(data));
    await rename(temporary, target);
    options.log(`wrote docs/EVIDENCE.md: ${plural(data.pulls.length, "pull request")}`);
    return 0;
  } catch (error) {
    await rm(temporary, { force: true });
    options.log(`evidence: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
}

if (import.meta.main) {
  process.exitCode = await runEvidence({
    gh: ghCli(),
    fetch,
    root: process.cwd(),
    log: (line) => {
      console.log(line);
    },
  });
}
