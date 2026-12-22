import { describe, expect, it } from "vitest";
import { ConfigError, parseConfig } from "../../src/config/schema.ts";

const minimal = { repo: "acme/shop", sonar: { organization: "acme", projectKey: "acme_shop" } };

function issuesOf(value: unknown) {
  try {
    parseConfig(value);
  } catch (error) {
    if (error instanceof ConfigError) return error.issues;
    throw error;
  }
  return [];
}

describe("parseConfig", () => {
  const withDefaults = {
    ...minimal,
    sonar: { ...minimal.sonar, minSeverity: "INFO", ignoreRules: [] },
    mainBranch: "main",
    language: "auto",
    merge: "tests-only",
    repair: true,
    keepAwake: true,
    scope: { include: ["src/**"], exclude: [], mustNeverBreak: [] },
    requiredChecks: [],
    pullRequests: { labels: [], reviewers: [] },
    budgets: { minutesPerCommit: 25, mutantsPerCommit: 80, maxAttemptsPerMutant: 2, mutationWorkers: 2, planWaitHours: 6, ciWaitMinutes: 30 },
    tirion: {},
    report: { branch: "main", markdownDir: "reports", slackWebhookEnv: "NIGHTAUDIT_SLACK_WEBHOOK", slackWhen: "always", html: true, image: true },
    agents: { model: "none", claudeModel: "sonnet", timeoutSec: 120, maxCallsPerCommit: 12, review: true, remember: true },
    fuzz: { enabled: false, maxFunctions: 3, runsPerProperty: 1000, minutesPerCommit: 5 },
  };

  it("fills in defaults", () => {
    expect(parseConfig(minimal)).toEqual(withDefaults);
  });

  it("treats empty keys and sections as missing", () => {
    expect(parseConfig({ ...minimal, merge: null, scope: null, budgets: { mutationWorkers: null }, tirion: { model: null } })).toEqual(
      withDefaults,
    );
  });

  it("keeps every value that is set", () => {
    const full = {
      repo: "acme/shop.js",
      mainBranch: "release/next",
      language: "python",
      merge: "none",
      repair: false,
      keepAwake: false,
      scope: { include: ["lib/**", "app/**"], exclude: ["lib/vendor/**"], mustNeverBreak: ["auth"] },
      requiredChecks: ["test", "lint (ubuntu-latest)"],
      pullRequests: { labels: ["x", "night-audit", "needs review: yes"], reviewers: ["mona", "mona-lisa_acme", "acme/core.team"] },
      sonar: { organization: "acme", projectKey: "acme:shop", minSeverity: "MAJOR", ignoreRules: ["typescript:S1135", "external_eslint_repo:@typescript-eslint/no-shadow"] },
      budgets: { minutesPerCommit: 1, mutantsPerCommit: 2, maxAttemptsPerMutant: 3, mutationWorkers: 4, planWaitHours: 0, ciWaitMinutes: 1 },
      tirion: { model: "openrouter/anthropic/claude-opus-4.5:beta" },
      report: { branch: "night-audit/reports", markdownDir: "docs/audit", slackWebhookEnv: "MY_HOOK", slackWhen: "needs-you", html: false, image: false },
      agents: { model: "claude-plan", claudeModel: "claude-opus-4-5[1m]", timeoutSec: 60, maxCallsPerCommit: 3, review: false, remember: false },
      fuzz: { enabled: true, maxFunctions: 1, runsPerProperty: 50, minutesPerCommit: 2 },
    };
    expect(parseConfig(full)).toEqual(full);
  });

  it("puts reports on mainBranch by default", () => {
    expect(parseConfig({ ...minimal, mainBranch: "trunk" }).report.branch).toBe("trunk");
    expect(parseConfig({ ...minimal, report: { branch: "nightaudit-reports" } }).report.branch).toBe("nightaudit-reports");
  });

  it.each([
    ["repo", { repo: undefined }, "is required"],
    ["repo", { repo: "shop" }, "owner/name"],
    ["repo", { repo: "https://github.com/acme/shop" }, "owner/name"],
    ["repo", { repo: "<owner>/<name>" }, "owner/name"],
    ["mainBranch", { mainBranch: "--force" }, "branch name"],
    ["mainBranch", { mainBranch: 1 }, "branch name"],
    ["language", { language: "ruby" }, "auto, typescript, python"],
    ["merge", { merge: "always" }, "tests-only, none, all"],
    ["merge", { merge: true }, "tests-only, none, all"],
    ["repair", { repair: "yes" }, "true or false"],
    ["keepAwake", { keepAwake: "yes" }, "true or false"],
    ["scope", { scope: ["src/**"] }, "mapping"],
    ["scope.include", { scope: { include: [] } }, "one or more glob patterns"],
    ["scope.include", { scope: { include: "src/**" } }, "one or more glob patterns"],
    ["scope.exclude", { scope: { exclude: "src/generated/**" } }, "list of glob patterns"],
    ["scope.exclude", { scope: { exclude: [""] } }, "list of glob patterns"],
    ["scope.mustNeverBreak", { scope: { mustNeverBreak: ["auth", 1] } }, "list of short descriptions"],
    ["requiredChecks", { requiredChecks: "test" }, "list of check names"],
    ["requiredChecks", { requiredChecks: { test: true } }, "list of check names"],
    ["requiredChecks", { requiredChecks: ["test", ""] }, "list of check names"],
    ["requiredChecks", { requiredChecks: ["test", 1] }, "list of check names"],
    ["pullRequests", { pullRequests: ["night-audit"] }, "mapping"],
    ["pullRequests.assignees", { pullRequests: { assignees: [] } }, "unknown key"],
    ["pullRequests.labels", { pullRequests: { labels: "night-audit" } }, "list of label names"],
    ["pullRequests.labels", { pullRequests: { labels: [""] } }, "list of label names"],
    ["pullRequests.labels", { pullRequests: { labels: [1] } }, "list of label names"],
    ["pullRequests.labels", { pullRequests: { labels: ["--repo"] } }, "list of label names"],
    ["pullRequests.labels", { pullRequests: { labels: ["audit "] } }, "list of label names"],
    ["pullRequests.labels", { pullRequests: { labels: ["a\nb"] } }, "list of label names"],
    ["pullRequests.reviewers", { pullRequests: { reviewers: "mona" } }, "organization/team"],
    ["pullRequests.reviewers", { pullRequests: { reviewers: ["@mona"] } }, "without '@'"],
    ["pullRequests.reviewers", { pullRequests: { reviewers: ["-mona"] } }, "organization/team"],
    ["pullRequests.reviewers", { pullRequests: { reviewers: ["mona lisa"] } }, "organization/team"],
    ["pullRequests.reviewers", { pullRequests: { reviewers: ["acme/"] } }, "organization/team"],
    ["pullRequests.reviewers", { pullRequests: { reviewers: ["acme/core/x"] } }, "organization/team"],
    ["sonar.organization", { sonar: { projectKey: "k" } }, "is required"],
    ["sonar.organization", { sonar: { organization: "my org", projectKey: "k" } }, "SonarQube key"],
    ["sonar.projectKey", { sonar: { organization: "acme" } }, "is required"],
    ["sonar.projectKey", { sonar: { organization: "acme", projectKey: 12 } }, "SonarQube key"],
    ["sonar.minSeverity", { sonar: { ...minimal.sonar, minSeverity: "major" } }, "INFO, MINOR, MAJOR, CRITICAL, BLOCKER"],
    ["sonar.ignoreRules", { sonar: { ...minimal.sonar, ignoreRules: "typescript:S1135" } }, "list of rule keys"],
    ["sonar.ignoreRules", { sonar: { ...minimal.sonar, ignoreRules: ["S1135"] } }, "with their repository"],
    ["sonar.ignoreRules", { sonar: { ...minimal.sonar, ignoreRules: [1] } }, "list of rule keys"],
    ["budgets.minutesPerCommit", { budgets: { minutesPerCommit: 0 } }, "whole number"],
    ["budgets.mutantsPerCommit", { budgets: { mutantsPerCommit: 1.5 } }, "whole number"],
    ["budgets.maxAttemptsPerMutant", { budgets: { maxAttemptsPerMutant: "2" } }, "whole number"],
    ["budgets.mutationWorkers", { budgets: { mutationWorkers: -1 } }, "whole number"],
    ["budgets.mutationWorkers", { budgets: { mutationWorkers: 0 } }, "1 or more"],
    ["budgets.planWaitHours", { budgets: { planWaitHours: -1 } }, "whole number of 0 or more"],
    ["budgets.planWaitHours", { budgets: { planWaitHours: 0.5 } }, "whole number of 0 or more"],
    ["budgets.ciWaitMinutes", { budgets: { ciWaitMinutes: 0 } }, "whole number of 1 or more"],
    ["budgets.ciWaitMinutes", { budgets: { ciWaitMinutes: 1.5 } }, "whole number of 1 or more"],
    ["tirion", { tirion: "sonnet" }, "mapping"],
    ["tirion.model", { tirion: { model: "--yolo" } }, "model for Tirion"],
    ["tirion.model", { tirion: { model: "/sonnet" } }, "model for Tirion"],
    ["tirion.model", { tirion: { model: "sonnet --yolo" } }, "model for Tirion"],
    ["tirion.model", { tirion: { model: "" } }, "model for Tirion"],
    ["tirion.model", { tirion: { model: 5 } }, "model for Tirion"],
    ["tirion.effort", { tirion: { effort: "high" } }, "unknown key"],
    ["report.branch", { report: { branch: "--force" } }, "branch name"],
    ["report.branch", { report: { branch: 1 } }, "branch name"],
    ["report.branch", { report: { branch: "nightaudit/reports" } }, "belong to the fixes and may be replaced"],
    ["report.branch", { report: { branch: "nightaudit" } }, "not under nightaudit/"],
    ["report.markdownDir", { report: { markdownDir: "../reports" } }, "inside the repository"],
    ["report.markdownDir", { report: { markdownDir: "/tmp" } }, "inside the repository"],
    ["report.slackWebhookEnv", { report: { slackWebhookEnv: "https://example.test/hook" } }, "environment variable"],
    ["report.slackWhen", { report: { slackWhen: "never" } }, "always, needs-you"],
    ["report.html", { report: { html: "yes" } }, "true or false"],
    ["report.image", { report: { image: 1 } }, "true or false"],
    ["agents", { agents: "claude-plan" }, "mapping"],
    ["agents.model", { agents: { model: "sonnet" } }, "none, claude-plan"],
    ["agents.claudeModel", { agents: { claudeModel: "--bare" } }, "Claude model"],
    ["agents.claudeModel", { agents: { claudeModel: "" } }, "Claude model"],
    ["agents.timeoutSec", { agents: { timeoutSec: 0 } }, "1 or more"],
    ["agents.maxCallsPerCommit", { agents: { maxCallsPerCommit: 0 } }, "1 or more"],
    ["agents.review", { agents: { review: "yes" } }, "true or false"],
    ["agents.remember", { agents: { remember: 1 } }, "true or false"],
    ["agents.apiKey", { agents: { apiKey: "x" } }, "unknown key"],
    ["token", { token: "x" }, "unknown key"],
    ["fuzz", { fuzz: true }, "mapping"],
    ["fuzz.enabled", { fuzz: { enabled: "yes" } }, "true or false"],
    ["fuzz.maxFunctions", { fuzz: { maxFunctions: 0 } }, "1 or more"],
    ["fuzz.runsPerProperty", { fuzz: { runsPerProperty: 0 } }, "1 or more"],
    ["fuzz.minutesPerCommit", { fuzz: { minutesPerCommit: 0 } }, "1 or more"],
    ["fuzz.seed", { fuzz: { seed: 1 } }, "unknown key"],
    ["budgets.minutes", { budgets: { minutes: 5 } }, "unknown key"],
  ])("reports %s for %j", (path, change, reason) => {
    expect(issuesOf({ ...minimal, ...change })).toEqual([{ path, reason: expect.stringContaining(reason) as string }]);
  });

  it.each([[[]], ["text"], [3]])("rejects %j as the whole file", (value) => {
    expect(issuesOf(value)[0]).toEqual({ path: "", reason: "must be a mapping of keys to values" });
  });

  it("lists every problem in one message", () => {
    expect(() => parseConfig({ merge: "x" }, "custom.yml")).toThrow(
      /^Invalid custom\.yml:\n {2}repo: is required.*\n {2}merge: .*\n {2}sonar\.organization: .*\n {2}sonar\.projectKey: /,
    );
  });

  it("does not repeat a webhook pasted in place of a variable name", () => {
    const hook = "https://example.test/hook";
    expect(JSON.stringify(issuesOf({ ...minimal, report: { slackWebhookEnv: hook } }))).not.toContain(hook);
  });
});
