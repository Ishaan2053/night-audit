export const LANGUAGES = ["auto", "typescript", "python"] as const;
export const MERGE_POLICIES = ["tests-only", "none", "all"] as const;

export const AGENT_MODELS = ["none", "claude-plan"] as const;
export const SLACK_WHEN = ["always", "needs-you"] as const;
/** The severities of SonarQube issues, the lowest first. */
export const SEVERITIES = ["INFO", "MINOR", "MAJOR", "CRITICAL", "BLOCKER"] as const;

export type Language = (typeof LANGUAGES)[number];
export type AgentModel = (typeof AGENT_MODELS)[number];
export type MergePolicy = (typeof MERGE_POLICIES)[number];
export type Severity = (typeof SEVERITIES)[number];
export type SlackWhen = (typeof SLACK_WHEN)[number];

/** The contents of `nightaudit.yml`, with defaults filled in. */
export interface NightAuditConfig {
  /** `owner/name` on GitHub. */
  repo: string;
  mainBranch: string;
  language: Language;
  merge: MergePolicy;
  /** Let Tirion repair a red pull request of a fix once. */
  repair: boolean;
  /** Keep the machine from sleeping while a run with `--hours` is active. */
  keepAwake: boolean;
  /** A file that matches `exclude` is out of scope, also when `include` matches it. */
  scope: { include: string[]; exclude: string[]; mustNeverBreak: string[] };
  /** Names of the check jobs that must pass for a merge. Empty: every check. */
  requiredChecks: string[];
  pullRequests: {
    /** Added to every pull request. They must exist in the repository. */
    labels: string[];
    /** Asked for a review when a pull request waits for a person: a login, or `organization/team`. */
    reviewers: string[];
  };
  sonar: {
    organization: string;
    projectKey: string;
    /** Issues below this severity are not fixed. The quality gate still counts them. */
    minSeverity: Severity;
    /** Keys of rules whose issues are not fixed, such as `typescript:S1135`. */
    ignoreRules: string[];
  };
  budgets: {
    minutesPerCommit: number;
    mutantsPerCommit: number;
    maxAttemptsPerMutant: number;
    mutationWorkers: number;
    /** How long to wait for a model provider that refuses. With 0, only the first three waits, 21 minutes. */
    planWaitHours: number;
    /** How long to wait for CI on a pull request, and for each analysis of SonarQube. */
    ciWaitMinutes: number;
  };
  tirion: {
    /** The model that Tirion works with. Without it, the setting saved in Tirion counts. */
    model?: string;
  };
  report: {
    /** The branch that gets the reports and run logs. `mainBranch` by default. */
    branch: string;
    markdownDir: string;
    /** Name of the environment variable that holds the webhook, never the webhook itself. */
    slackWebhookEnv: string;
    /** With `needs-you`, a night that needs nobody is not posted, unless its report could not be committed. */
    slackWhen: SlackWhen;
    html: boolean;
    /** Also draw the card of the night as a PNG of 1200x630. */
    image: boolean;
  };
  agents: {
    /** `claude-plan` asks Claude through the `claude` command. With `none`, only fixed rules decide. */
    model: AgentModel;
    /** An alias such as `sonnet`, or a full model name. */
    claudeModel: string;
    /** Limit of one call. */
    timeoutSec: number;
    /** Model calls per commit, of all agents together; then the fixed rules decide. */
    maxCallsPerCommit: number;
    /** With a model, a second agent reviews each finished fix. It advises, never blocks. */
    review: boolean;
    /** Skip for 30 days the mutants that Tirion could not kill on an earlier night. Needs no model. */
    remember: boolean;
  };
  /** Property tests that Tirion writes for changed functions. Off by default. */
  fuzz: {
    enabled: boolean;
    /** Most functions to write properties for, per commit. */
    maxFunctions: number;
    /** Inputs per property. */
    runsPerProperty: number;
    minutesPerCommit: number;
  };
}

export interface ConfigIssue {
  /** Dotted field path, such as `budgets.mutationWorkers`. Empty for the file as a whole. */
  path: string;
  reason: string;
}

export class ConfigError extends Error {
  override readonly name = "ConfigError";
  readonly issues: readonly ConfigIssue[];

  constructor(source: string, issues: readonly ConfigIssue[]) {
    const lines = issues.map(({ path, reason }) => (path === "" ? `  ${reason}` : `  ${path}: ${reason}`));
    super([`Invalid ${source}:`, ...lines].join("\n"));
    this.issues = issues;
  }
}

/** `parse` returns undefined when the value does not match `expected`. */
interface Rule<T> {
  /** The reason in the issue. */
  expected: string;
  parse: (value: unknown) => T | undefined;
}

function text(expected: string, accepts: (value: string) => boolean): Rule<string> {
  return { expected, parse: (value) => (typeof value === "string" && accepts(value) ? value : undefined) };
}

function oneOf<T extends string>(allowed: readonly T[]): Rule<T> {
  return {
    expected: `must be one of: ${allowed.join(", ")}`,
    parse: (value) => allowed.find((item) => item === value),
  };
}

function isText(value: unknown): value is string {
  return typeof value === "string" && value.trim() !== "";
}

function textList(expected: string, minLength: number): Rule<string[]> {
  return {
    expected,
    parse: (value) =>
      Array.isArray(value) && value.length >= minLength && value.every(isText) ? value : undefined,
  };
}

/** A list, which can be empty, of texts that all match `form`. */
function listOf(expected: string, form: RegExp): Rule<string[]> {
  return {
    expected,
    parse: (value) => (Array.isArray(value) && value.every((item) => isText(item) && form.test(item)) ? value : undefined),
  };
}

/** A key without a repository, such as `S1135`, would never match an issue. */
const RULE_KEYS = listOf("must be a list of rule keys with their repository, such as typescript:S1135", /^[^\s:]+:\S+$/);
// Labels and reviewers become arguments of `gh`, so they must not look like options.
const LABELS = listOf("must be a list of label names, each on one line, without spaces around it or '-' at its start", /^[^\s-](?:.*\S)?$/);
const REVIEWERS = listOf(
  "must be a list of GitHub logins or teams written as organization/team, without '@'",
  /^[A-Za-z0-9][\w-]*(?:\/[A-Za-z0-9_][\w.-]*)?$/,
);

function isInsideRepo(path: string): boolean {
  return path.trim() !== "" && !/^(?:[\\/~]|[A-Za-z]:)/.test(path) && !path.split(/[\\/]/).includes("..");
}

const REPO = text("must be a GitHub repository written as owner/name", (value) =>
  /^[A-Za-z0-9][\w-]*\/[\w.-]+$/.test(value),
);
const isBranch = (value: string): boolean => /^[^\s-]\S*$/.test(value);
const BRANCH = text("must be a branch name", isBranch);
// `nightaudit` alone is refused too: git cannot have it beside `nightaudit/<name>`.
const REPORT_BRANCH = text(
  "must be a branch name that is not under nightaudit/: those branches belong to the fixes and may be replaced",
  (value) => isBranch(value) && !/^nightaudit(?:\/|$)/.test(value),
);
const SONAR_KEY = text("must be a SonarQube key (letters, digits, '-', '_', '.', ':')", isSonarKey);
const REPO_PATH = text("must be a relative path inside the repository", isInsideRepo);
// The reason never repeats the value: the likely mistake is pasting the webhook itself.
const ENV_NAME = text(
  "must be the name of an environment variable (letters, digits, '_'), not the secret itself",
  (value) => /^[A-Za-z_]\w*$/.test(value),
);
// It becomes a command-line argument, so it must not look like an option.
const MODEL_NAME = text("must be the name of a Claude model, such as sonnet", (value) => /^[A-Za-z0-9][\w.:[\]-]*$/.test(value));
// An argument too. Some providers put their name before the model's, with a slash.
const TIRION_MODEL_NAME = text("must be the name of a model for Tirion, such as claude-opus-5-5", (value) => /^[A-Za-z0-9][\w.:/[\]-]*$/.test(value));
function wholeNumber(min: number): Rule<number> {
  return {
    expected: `must be a whole number of ${String(min)} or more`,
    parse: (value) => (typeof value === "number" && Number.isSafeInteger(value) && value >= min ? value : undefined),
  };
}

const POSITIVE_INTEGER = wholeNumber(1);
const NON_NEGATIVE_INTEGER = wholeNumber(0);
const BOOLEAN: Rule<boolean> = {
  expected: "must be true or false",
  parse: (value) => (typeof value === "boolean" ? value : undefined),
};

export function isSonarKey(value: string): boolean {
  return /^[\w.:-]+$/.test(value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Reads one YAML mapping and collects every problem instead of stopping at the first. */
class Section {
  readonly #values: Record<string, unknown>;
  readonly #path: string;
  readonly #issues: ConfigIssue[];
  readonly #isMapping: boolean;

  constructor(value: unknown, path: string, keys: readonly string[], issues: ConfigIssue[]) {
    // A key with nothing after it is null in YAML; treat it like a missing key.
    const present = value ?? {};
    this.#isMapping = isRecord(present);
    this.#values = isRecord(present) ? present : {};
    this.#path = path;
    this.#issues = issues;
    if (!this.#isMapping) issues.push({ path, reason: "must be a mapping of keys to values" });
    for (const key of Object.keys(this.#values)) {
      if (!keys.includes(key)) this.#report(key, `unknown key; expected one of: ${keys.join(", ")}`);
    }
  }

  section(key: string, keys: readonly string[]): Section {
    return new Section(this.#values[key], this.#pathOf(key), keys, this.#issues);
  }

  /** Returns the fallback for an invalid value too; the reported issue makes the parse fail. */
  optional<T>(key: string, rule: Rule<T>, fallback: T): T {
    const value = this.#values[key] ?? undefined;
    if (value === undefined) return fallback;
    const parsed = rule.parse(value);
    if (parsed === undefined) this.#report(key, rule.expected);
    return parsed ?? fallback;
  }

  required(key: string, rule: Rule<string>): string {
    if (this.#isMapping && (this.#values[key] ?? undefined) === undefined) {
      this.#report(key, `is required; ${rule.expected}`);
    }
    return this.optional(key, rule, "");
  }

  #pathOf(key: string): string {
    return this.#path === "" ? key : `${this.#path}.${key}`;
  }

  #report(key: string, reason: string): void {
    this.#issues.push({ path: this.#pathOf(key), reason });
  }
}

const ROOT_KEYS = ["repo", "mainBranch", "language", "merge", "repair", "keepAwake", "scope", "requiredChecks", "pullRequests", "sonar", "budgets", "tirion", "report", "agents", "fuzz"];
const BUDGET_KEYS = ["minutesPerCommit", "mutantsPerCommit", "maxAttemptsPerMutant", "mutationWorkers", "planWaitHours", "ciWaitMinutes"];
const AGENT_KEYS = ["model", "claudeModel", "timeoutSec", "maxCallsPerCommit", "review", "remember"];
const FUZZ_KEYS = ["enabled", "maxFunctions", "runsPerProperty", "minutesPerCommit"];

/** Validates parsed YAML and fills in defaults. Throws a `ConfigError` listing every problem. */
export function parseConfig(value: unknown, source = "nightaudit.yml"): NightAuditConfig {
  const issues: ConfigIssue[] = [];
  const root = new Section(value, "", ROOT_KEYS, issues);
  const scope = root.section("scope", ["include", "exclude", "mustNeverBreak"]);
  const pullRequests = root.section("pullRequests", ["labels", "reviewers"]);
  const sonar = root.section("sonar", ["organization", "projectKey", "minSeverity", "ignoreRules"]);
  const budgets = root.section("budgets", BUDGET_KEYS);
  const report = root.section("report", ["branch", "markdownDir", "slackWebhookEnv", "slackWhen", "html", "image"]);
  const agents = root.section("agents", AGENT_KEYS);
  const fuzz = root.section("fuzz", FUZZ_KEYS);

  const tirionModel = root.section("tirion", ["model"]).optional<string | undefined>("model", TIRION_MODEL_NAME, undefined);
  const mainBranch = root.optional("mainBranch", BRANCH, "main");
  const config: NightAuditConfig = {
    repo: root.required("repo", REPO),
    mainBranch,
    language: root.optional("language", oneOf(LANGUAGES), "auto"),
    merge: root.optional("merge", oneOf(MERGE_POLICIES), "tests-only"),
    repair: root.optional("repair", BOOLEAN, true),
    keepAwake: root.optional("keepAwake", BOOLEAN, true),
    scope: {
      include: scope.optional("include", textList("must be a list of one or more glob patterns", 1), ["src/**"]),
      exclude: scope.optional("exclude", textList("must be a list of glob patterns", 0), []),
      mustNeverBreak: scope.optional("mustNeverBreak", textList("must be a list of short descriptions", 0), []),
    },
    requiredChecks: root.optional("requiredChecks", textList("must be a list of check names", 0), []),
    pullRequests: {
      labels: pullRequests.optional("labels", LABELS, []),
      reviewers: pullRequests.optional("reviewers", REVIEWERS, []),
    },
    sonar: {
      organization: sonar.required("organization", SONAR_KEY),
      projectKey: sonar.required("projectKey", SONAR_KEY),
      minSeverity: sonar.optional("minSeverity", oneOf(SEVERITIES), "INFO"),
      ignoreRules: sonar.optional("ignoreRules", RULE_KEYS, []),
    },
    budgets: {
      minutesPerCommit: budgets.optional("minutesPerCommit", POSITIVE_INTEGER, 25),
      mutantsPerCommit: budgets.optional("mutantsPerCommit", POSITIVE_INTEGER, 80),
      maxAttemptsPerMutant: budgets.optional("maxAttemptsPerMutant", POSITIVE_INTEGER, 2),
      mutationWorkers: budgets.optional("mutationWorkers", POSITIVE_INTEGER, 2),
      planWaitHours: budgets.optional("planWaitHours", NON_NEGATIVE_INTEGER, 6),
      ciWaitMinutes: budgets.optional("ciWaitMinutes", POSITIVE_INTEGER, 30),
    },
    tirion: tirionModel === undefined ? {} : { model: tirionModel },
    report: {
      branch: report.optional("branch", REPORT_BRANCH, mainBranch),
      markdownDir: report.optional("markdownDir", REPO_PATH, "reports"),
      slackWebhookEnv: report.optional("slackWebhookEnv", ENV_NAME, "NIGHTAUDIT_SLACK_WEBHOOK"),
      slackWhen: report.optional("slackWhen", oneOf(SLACK_WHEN), "always"),
      html: report.optional("html", BOOLEAN, true),
      image: report.optional("image", BOOLEAN, true),
    },
    agents: {
      model: agents.optional("model", oneOf(AGENT_MODELS), "none"),
      claudeModel: agents.optional("claudeModel", MODEL_NAME, "sonnet"),
      timeoutSec: agents.optional("timeoutSec", POSITIVE_INTEGER, 120),
      maxCallsPerCommit: agents.optional("maxCallsPerCommit", POSITIVE_INTEGER, 12),
      review: agents.optional("review", BOOLEAN, true),
      remember: agents.optional("remember", BOOLEAN, true),
    },
    fuzz: {
      enabled: fuzz.optional("enabled", BOOLEAN, false),
      maxFunctions: fuzz.optional("maxFunctions", POSITIVE_INTEGER, 3),
      runsPerProperty: fuzz.optional("runsPerProperty", POSITIVE_INTEGER, 1000),
      minutesPerCommit: fuzz.optional("minutesPerCommit", POSITIVE_INTEGER, 5),
    },
  };
  if (issues.length > 0) throw new ConfigError(source, issues);
  return config;
}
