interface FakePullRequest {
  number: number;
  url: string;
  state: "OPEN" | "CLOSED" | "MERGED";
  headRefName: string;
  headRefOid: string;
  isCrossRepository: boolean;
  mergeCommit: { oid: string } | null;
  statusCheckRollup: Record<string, string>[] | null;
  comments: { body: string; url: string }[];
  labels: string[];
  /** Logins, and teams as `team:<name>`. */
  reviewers: string[];
}

/** An in-memory GitHub that answers the `gh pr` commands Night Audit uses. */
export class FakeGh {
  readonly pulls: FakePullRequest[] = [];
  readonly calls: (readonly string[])[] = [];
  /** Subcommand whose next call takes effect and then fails, like a lost connection. */
  loseReplyTo: string | undefined;
  /** Makes `gh pr merge` succeed without merging, as with a merge queue. */
  queueMerges = false;
  /** The logs of jobs of GitHub Actions, by job id, for `gh api repos/acme/shop/actions/jobs/<id>/logs`. */
  readonly jobLogs = new Map<string, string>();
  /** The labels of the repository. */
  readonly repoLabels = new Set<string>(["night-audit", "needs review: yes"]);
  /** Who can be asked for a review, as in `reviewers` of a pull request. */
  readonly collaborators = new Set<string>(["mona", "team:core"]);

  readonly run = (args: readonly string[]): Promise<string> => {
    this.calls.push(args);
    try {
      const reply = this.#answer(args);
      if (this.loseReplyTo !== args[1]) return Promise.resolve(reply);
      this.loseReplyTo = undefined;
      return Promise.reject(new Error("connection lost"));
    } catch (error) {
      return Promise.reject(error as Error);
    }
  };

  add(pull: Partial<FakePullRequest> = {}): FakePullRequest {
    const number = this.pulls.length + 1;
    const added: FakePullRequest = {
      number,
      url: `https://github.com/acme/shop/pull/${String(number)}`,
      state: "OPEN",
      headRefName: "nightaudit/abc-fixer",
      headRefOid: `head${String(number)}`,
      isCrossRepository: false,
      mergeCommit: null,
      statusCheckRollup: [],
      comments: [],
      labels: [],
      reviewers: [],
      ...pull,
    };
    this.pulls.push(added);
    return added;
  }

  /** How often a subcommand of `gh pr` was run. */
  count(subcommand: string): number {
    return this.calls.filter((args) => args[1] === subcommand).length;
  }

  #answer(args: readonly string[]): string {
    const option = (name: string): string => {
      const index = args.indexOf(name);
      if (index === -1) throw new Error(`missing ${name}`);
      return args[index + 1] ?? "";
    };
    if (args[0] === "api") return this.#api(args);
    if (args[0] !== "pr" || option("--repo") !== "acme/shop") throw new Error("unexpected command");
    switch (args[1]) {
      case "list":
        return JSON.stringify(this.pulls.filter((pull) => pull.headRefName === option("--head")));
      case "create":
        return `${this.add({ headRefName: option("--head") }).url}\n`;
      case "view":
        return JSON.stringify(this.#pull(args[2]));
      case "merge":
        this.#merge(this.#pull(args[2]), option("--match-head-commit"));
        return "";
      case "comment": {
        const pull = this.#pull(args[2]);
        const url = `${pull.url}#issuecomment-${String(pull.comments.length + 1)}`;
        pull.comments.push({ body: option("--body"), url });
        return `${url}\n`;
      }
      default:
        throw new Error(`unexpected gh pr ${args[1] ?? ""}`);
    }
  }

  /** The calls that change labels or reviewers: the path after the repository, and the field. */
  get posts(): string[] {
    return this.calls.filter((args) => args[2] === "POST").map((args) => `${(args[3] ?? "").replace("repos/acme/shop/", "")} ${args[5] ?? ""}`);
  }

  #post(path: string, field: string): string {
    const [, number, target] = /^repos\/acme\/shop\/(?:issues|pulls)\/(\d+)\/(labels|requested_reviewers)$/.exec(path) ?? [];
    const pull = this.#pull(number);
    const [, key, value = ""] = /^(\w+)\[\]=(.+)$/.exec(field) ?? [];
    if (target === "labels" && key === "labels") {
      // Like GitHub, which creates a label that does not exist.
      this.repoLabels.add(value);
      pull.labels = [...new Set([...pull.labels, value])];
      return "[]";
    }
    const reviewer = key === "team_reviewers" ? `team:${value}` : value;
    if (!this.collaborators.has(reviewer)) throw new Error("gh: Reviews may only be requested from collaborators. (HTTP 422)");
    pull.reviewers = [...new Set([...pull.reviewers, reviewer])];
    return "{}";
  }

  #api(args: readonly string[]): string {
    if (args[1] === "--method" && args[2] === "POST" && args[4] === "--raw-field") return this.#post(args[3] ?? "", args[5] ?? "");
    const label = /^repos\/acme\/shop\/labels\/([^/]+)$/.exec(args[1] ?? "")?.[1];
    if (label !== undefined) {
      if (!this.repoLabels.has(decodeURIComponent(label))) throw new Error("gh: Not Found (HTTP 404)");
      return "{}";
    }
    const job = /^repos\/acme\/shop\/actions\/jobs\/(\d+)\/logs$/.exec(args[1] ?? "")?.[1];
    if (args.length !== 2 || job === undefined) throw new Error("unexpected gh api call");
    const log = this.jobLogs.get(job);
    if (log === undefined) throw new Error("gh: Not Found (HTTP 404)");
    return log;
  }

  #pull(number: string | undefined): FakePullRequest {
    const pull = this.pulls.find((candidate) => String(candidate.number) === number);
    if (pull === undefined) throw new Error("no such pull request");
    return pull;
  }

  #merge(pull: FakePullRequest, head: string): void {
    if (head !== pull.headRefOid) throw new Error("head commit changed");
    if (this.queueMerges) return;
    pull.state = "MERGED";
    pull.mergeCommit = { oid: `merge${String(pull.number)}` };
  }
}
