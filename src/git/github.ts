import type { Ledger, Reconciled } from "../ledger/ledger.ts";
import type { EffectKey, StepKey } from "../ledger/entries.ts";
import { runCommand } from "./command.ts";
import { findGh } from "./executable.ts";

/** Runs the GitHub CLI with the given arguments and returns its standard output. */
export type Gh = (args: readonly string[]) => Promise<string>;

/** The real `gh`. It reads its token from `GITHUB_TOKEN` or its own login. */
export function ghCli(timeoutMs = 60_000): Gh {
  const file = findGh();
  const env = { GH_PROMPT_DISABLED: "1", GH_NO_UPDATE_NOTIFIER: "1", NO_COLOR: "1" };
  return (args) => runCommand(file, args, { label: `gh ${args.slice(0, 2).join(" ")}`, timeoutMs, env });
}

// Type aliases, not interfaces: the ledger stores these as JSON values.
export type PullRequestRef = { number: number; url: string };
export type MergeResult = { number: number; mergeCommit: string };
export type CommentRef = { url: string };

export interface PullRequest extends PullRequestRef {
  branch: string;
  headSha: string;
  state: "OPEN" | "CLOSED" | "MERGED";
}

/** `skipped` is a check that did not run (`SKIPPED`, `NEUTRAL`): it neither passes nor fails. */
export type CheckState = "passed" | "skipped" | "pending" | "failed";

export interface PullRequestChecks {
  /** The commit the checks ran on; pass it to `merge`. */
  headSha: string;
  /**
   * `none` when no check has been reported, which is normal just after a push; `no-run` when every
   * check was skipped, so none ran. Only `passed` lets a pull request merge.
   */
  state: Exclude<CheckState, "skipped"> | "none" | "no-run";
  checks: { name: string; state: CheckState; url?: string }[];
}

export interface NewPullRequest {
  /** Must already be pushed. */
  branch: string;
  base: string;
  title: string;
  body: string;
}

interface ListedPullRequest extends PullRequestRef {
  headRefName: string;
  headRefOid: string;
  state: PullRequest["state"];
  isCrossRepository: boolean;
}

/** A check run (name, status, conclusion, detailsUrl) or a commit status (context, state, targetUrl). */
interface RollupItem {
  name?: string;
  status?: string;
  conclusion?: string;
  detailsUrl?: string;
  context?: string;
  state?: string;
  targetUrl?: string;
}

const SKIPPED = ["NEUTRAL", "SKIPPED"];
const PENDING = ["PENDING", "EXPECTED"];

/** Anything not known to be good counts as failed. */
function checkState(item: RollupItem): CheckState {
  if (item.status !== undefined && item.status !== "COMPLETED") return "pending";
  const outcome = item.conclusion ?? item.state ?? "";
  if (outcome === "SUCCESS") return "passed";
  if (SKIPPED.includes(outcome)) return "skipped";
  return PENDING.includes(outcome) ? "pending" : "failed";
}

/**
 * `failed` wins over `pending`, which wins over `passed`; `none` without checks, `no-run` when every
 * check was skipped. `passed` needs at least one check that passed.
 */
export function overallState(states: readonly CheckState[]): PullRequestChecks["state"] {
  if (states.length === 0) return "none";
  const worst = (["failed", "pending", "passed"] as const).find((state) => states.includes(state));
  return worst ?? "no-run";
}

/**
 * All pull requests from a branch of this repository, in any state: first the open ones, then the
 * newest. Forks are ignored, since anyone can open one from a branch with the same name.
 */
export async function pullsFromBranch(gh: Gh, repo: string, branch: string): Promise<PullRequest[]> {
  const fields = "number,url,state,headRefName,headRefOid,isCrossRepository";
  const args = ["pr", "list", "--head", branch, "--state", "all", "--limit", "100", "--json", fields, "--repo", repo];
  const listed = JSON.parse(await gh(args)) as ListedPullRequest[];
  return listed
    .filter((pr) => !pr.isCrossRepository && pr.headRefName === branch)
    .sort((a, b) => Number(b.state === "OPEN") - Number(a.state === "OPEN") || b.number - a.number)
    .map(({ number, url, state, headRefOid }) => ({ number, url, state, branch, headSha: headRefOid }));
}

/**
 * Pull requests of one repository. Every change goes through the ledger, so it happens once
 * per step even when the process is killed halfway.
 */
export class PullRequests {
  readonly #gh: Gh;
  readonly #repo: string;
  readonly #ledger: Pick<Ledger, "once">;

  /** `repo` is `owner/name`. */
  constructor(gh: Gh, repo: string, ledger: Pick<Ledger, "once">) {
    this.#gh = gh;
    this.#repo = repo;
    this.#ledger = ledger;
  }

  /** The pull request from a branch of this repository: the open one, else the newest. */
  async findByBranch(branch: string): Promise<PullRequest | undefined> {
    return (await pullsFromBranch(this.#gh, this.#repo, branch))[0];
  }

  /** Effect `<step>:pr`. */
  create(step: StepKey, { branch, base, title, body }: NewPullRequest): Promise<PullRequestRef> {
    return this.#ledger.once<PullRequestRef>(
      `${step}:pr`,
      async () => {
        const args = ["create", "--head", branch, "--base", base, "--title", title, "--body", body];
        const url = /https:\/\/\S+\/pull\/(\d+)/.exec(await this.#pr(args));
        if (url === null) throw new Error(`gh pr create did not print a pull request URL for ${branch}`);
        return { number: Number(url[1]), url: url[0] };
      },
      async () => {
        const pr = await this.findByBranch(branch);
        return pr ? { happened: true, result: { number: pr.number, url: pr.url } } : { happened: false };
      },
    );
  }

  /** Checks on the head commit. A failed check stays failed here even if it was run again. */
  async readChecks(number: number): Promise<PullRequestChecks> {
    const view = await this.#view<{ headRefOid: string; statusCheckRollup: RollupItem[] | null }>(
      number,
      "headRefOid,statusCheckRollup",
    );
    const checks = (view.statusCheckRollup ?? []).map((item) => {
      const url = item.detailsUrl ?? item.targetUrl ?? "";
      return { name: item.name ?? item.context ?? "unknown", state: checkState(item), ...(url !== "" && { url }) };
    });
    return { headSha: view.headRefOid, state: overallState(checks.map(({ state }) => state)), checks };
  }

  /**
   * Effect `<step>:merge`. Squash-merges only if `headSha` is still the head, so nothing that
   * was pushed after the checks is merged.
   */
  squashMerge(step: StepKey, number: number, headSha: string): Promise<MergeResult> {
    return this.#ledger.once<MergeResult>(
      `${step}:merge`,
      async () => {
        await this.#pr(["merge", String(number), "--squash", "--match-head-commit", headSha]);
        // gh also succeeds when it only queued the pull request or turned on auto-merge.
        const merged = await this.#findMerge(number);
        if (!merged.happened) throw new Error(`Pull request #${String(number)} was not merged right away`);
        return merged.result;
      },
      () => this.#findMerge(number),
    );
  }

  /** Effect `<step>:comment-<name>`. A hidden marker in the comment identifies it later. */
  comment(step: StepKey, name: string, number: number, body: string): Promise<CommentRef> {
    const key = `${step}:comment-${name}` as const;
    const marker = `<!-- nightaudit ${key} -->`;
    return this.#ledger.once<CommentRef>(
      key,
      async () => ({ url: (await this.#pr(["comment", String(number), "--body", `${body}\n\n${marker}`])).trim() }),
      async () => {
        const { comments } = await this.#view<{ comments: { body: string; url: string }[] }>(number, "comments");
        const posted = comments.find((comment) => comment.body.includes(marker));
        return posted ? { happened: true, result: { url: posted.url } } : { happened: false };
      },
    );
  }

  /**
   * Effect `<step>:labels`. Adding a label twice does no harm, so an interrupted try runs again. Every
   * label is tried; an `AggregateError` names those that failed.
   *
   * Labels and reviewers go through the REST API: `gh pr edit` (gh 2.45.0) always asks for the classic
   * projects of the pull request, which GitHub no longer answers, so it fails.
   */
  async addLabels(step: StepKey, number: number, labels: readonly string[]): Promise<void> {
    await this.#addEach(`${step}:labels`, labels, async (label) => {
      // Fails when the label does not exist. Without this, the API would create it.
      await this.#gh(["api", `repos/${this.#repo}/labels/${encodeURIComponent(label)}`]);
      await this.#post(`issues/${String(number)}/labels`, `labels[]=${label}`);
    });
  }

  /** Effect `<step>:reviewers`, like `addLabels`. A reviewer is a login or `organization/team`. */
  async requestReviewers(step: StepKey, number: number, reviewers: readonly string[]): Promise<void> {
    await this.#addEach(`${step}:reviewers`, reviewers, async (reviewer) => {
      await this.#post(`pulls/${String(number)}/requested_reviewers`, this.#reviewerField(reviewer));
    });
  }

  /** The API takes only the name of a team, and looks for it in the organization of the repository. */
  #reviewerField(reviewer: string): string {
    const [organization = "", team] = reviewer.split("/");
    if (team === undefined) return `reviewers[]=${reviewer}`;
    const [owner = ""] = this.#repo.split("/");
    if (organization.toLowerCase() !== owner.toLowerCase()) throw new Error(`not a team of ${owner}, which owns the repository`);
    return `team_reviewers[]=${team}`;
  }

  /** One effect for all names. One call per name, so that a wrong name does not stop the others. */
  async #addEach(key: EffectKey, names: readonly string[], add: (name: string) => Promise<void>): Promise<void> {
    if (names.length === 0) return;
    await this.#ledger.once<readonly string[]>(
      key,
      async () => {
        const errors: unknown[] = [];
        const problems: string[] = [];
        for (const name of names) {
          try {
            await add(name);
          } catch (error) {
            errors.push(error);
            problems.push(`${name}: ${error instanceof Error ? error.message : String(error)}`);
          }
        }
        if (errors.length > 0) throw new AggregateError(errors, problems.join("; "));
        return names;
      },
      () => ({ happened: false }),
    );
  }

  /** `field` is `key=value`; `gh` sends the value as it is. */
  #post(path: string, field: string): Promise<string> {
    return this.#gh(["api", "--method", "POST", `repos/${this.#repo}/${path}`, "--raw-field", field]);
  }

  /**
   * The whole log of a job of GitHub Actions, as in the `job/<id>` part of a check's URL. Through the
   * REST API: `gh run view --log-failed` (gh 2.45.0) printed nothing for a failed job.
   */
  async jobLog(jobId: string): Promise<string> {
    if (!/^\d+$/.test(jobId)) throw new RangeError(`not a job id: ${jobId}`);
    return this.#gh(["api", `repos/${this.#repo}/actions/jobs/${jobId}/logs`]);
  }

  async #findMerge(number: number): Promise<Reconciled<MergeResult>> {
    const view = await this.#view<{ state: string; mergeCommit: { oid: string } | null }>(number, "state,mergeCommit");
    if (view.state !== "MERGED") return { happened: false };
    return { happened: true, result: { number, mergeCommit: view.mergeCommit?.oid ?? "" } };
  }

  async #view<T>(number: number, fields: string): Promise<T> {
    return JSON.parse(await this.#pr(["view", String(number), "--json", fields])) as T;
  }

  #pr(args: readonly string[]): Promise<string> {
    return this.#gh(["pr", ...args, "--repo", this.#repo]);
  }
}
