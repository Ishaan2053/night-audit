import { stringify } from "yaml";
import type { DetectedProject, NodeProject, PythonProject } from "./detect.ts";

export interface RepoIdentity {
  repo: string;
  mainBranch: string;
  organization: string;
  projectKey: string;
}

const TEST_PATTERNS = {
  typescript: ["**/*.test.*", "**/*.spec.*", "**/__tests__/**", "test/**", "tests/**", "spec/**"],
  python: ["**/test_*.py", "**/*_test.py", "**/conftest.py", "test/**", "tests/**"],
} as const;

function scalar(value: string): string {
  return stringify(value, { lineWidth: 0 }).trimEnd();
}

export function configTemplate(identity: RepoIdentity, project: DetectedProject): string {
  const include = project.sourceDirs.map((dir) => JSON.stringify(dir === "." ? "**" : `${dir}/**`));
  return `# Night Audit configuration. Secrets are read from environment variables, never from this file.
repo: ${scalar(identity.repo)}
mainBranch: ${scalar(identity.mainBranch)}
language: ${project.language} # auto | typescript (also JavaScript) | python
merge: tests-only # tests-only | none | all
repair: true # let Tirion repair a red pull request once
keepAwake: true # keep the machine from sleeping while a run with --hours is active
scope:
  include: [${include.join(", ")}]
  exclude: [] # globs of files to leave out, also when include matches them, such as "src/generated/**"
  mustNeverBreak: [] # hints for the fixer, such as "auth" or "money math"
requiredChecks: [] # names of the check jobs that must pass, such as test-and-scan; empty: every check
pullRequests:
  labels: [] # added to every pull request; they must exist in the repository, such as "night-audit"
  reviewers: [] # logins or organization/team, asked only when a pull request waits for a person; not the author, GitHub refuses that
sonar:
  organization: ${scalar(identity.organization)}
  projectKey: ${scalar(identity.projectKey)}
  minSeverity: INFO # INFO (every issue) | MINOR | MAJOR | CRITICAL | BLOCKER; lower issues are not fixed, the quality gate still counts them
  ignoreRules: [] # keys of rules whose issues are not fixed, such as "typescript:S1135"
budgets:
  minutesPerCommit: 25
  mutantsPerCommit: 80
  maxAttemptsPerMutant: 2
  mutationWorkers: 2
  planWaitHours: 6 # hours to wait for a model provider that refuses, such as at a plan limit; 0: three short waits, 21 minutes in all
  ciWaitMinutes: 30 # minutes to wait for CI, and for each analysis of SonarQube, before the commit is parked
tirion:
  # model: claude-opus-5-5 # the model Tirion works with; not set: the one saved in Tirion on this machine
report:
  branch: ${scalar(identity.mainBranch)} # gets the reports and run logs; if ${identity.mainBranch} is protected, name another one, such as night-audit-reports, which is created
  markdownDir: reports
  slackWebhookEnv: NIGHTAUDIT_SLACK_WEBHOOK # the variable's name, not the webhook
  slackWhen: always # always | needs-you (only nights that need a person, or whose report could not be committed)
  html: true
  image: true # a 1200x630 picture of the night, <markdownDir>/<night>.png
agents:
  model: none # none | claude-plan (asks Claude through the claude command, on your plan; the brief, the triage and the reviewer need it)
  claudeModel: sonnet
  timeoutSec: 120 # seconds for one call of claude
  maxCallsPerCommit: 12 # model calls of all agents together, then the fixed rules decide
  review: true # a second agent reviews Tirion's change before the pull request; advises, never blocks
  remember: true # for 30 days, skip mutants that Tirion could not kill on an earlier night; needs no model
fuzz: # property tests that Tirion writes for changed functions; off by default
  enabled: false
  maxFunctions: 3 # functions per commit
  runsPerProperty: 1000 # inputs per property
  minutesPerCommit: 5
`;
}

export function sonarTemplate(identity: RepoIdentity, project: DetectedProject): string {
  const patterns = TEST_PATTERNS[project.language].join(",");
  const tests = project.sourceDirs.includes(".") ? ["."] : [...project.sourceDirs, ...project.testDirs];
  const coverage =
    project.language === "python"
      ? "sonar.python.coverage.reportPaths=coverage.xml"
      : "sonar.javascript.lcov.reportPaths=coverage/lcov.info";
  return `sonar.organization=${identity.organization}
sonar.projectKey=${identity.projectKey}

sonar.sources=${project.sourceDirs.join(",")}
sonar.exclusions=${patterns}
# Sources are listed here too so that tests placed next to the code count as tests.
sonar.tests=${tests.join(",")}
sonar.test.inclusions=${patterns}
${coverage}
sonar.sourceEncoding=UTF-8
`;
}

function nodeSetup(project: NodeProject): string[] {
  const steps: string[] = [];
  if (project.packageManager === "pnpm") {
    steps.push("- uses: pnpm/action-setup@73e46992e05b19abd31f2f3c20e0e7370d762115 # v6.1.1");
    if (!project.pinsPackageManager) steps.push("  with:", "    version: latest");
  }
  steps.push("- uses: actions/setup-node@v7", "  with:", "    node-version: 22");
  // setup-node would run yarn before Corepack provides it, so Yarn is not cached.
  if (project.hasLockfile && project.packageManager !== "yarn") steps.push(`    cache: ${project.packageManager}`);
  if (project.packageManager === "yarn") steps.push("- run: corepack enable");
  return steps;
}

function nodeInstall({ packageManager, hasLockfile, yarnBerry }: NodeProject): string {
  if (packageManager === "npm") return hasLockfile ? "npm ci" : "npm install";
  if (!hasLockfile) return `${packageManager} install`;
  return `${packageManager} install ${yarnBerry ? "--immutable" : "--frozen-lockfile"}`;
}

/** Runs a binary of the repository's dependencies, in the workflow and in a report's reproduce line. */
export const NODE_EXEC = { npm: "npx --no-install", pnpm: "pnpm exec", yarn: "yarn run" } as const satisfies Record<
  NodeProject["packageManager"],
  string
>;

/** Runs the suite in the workflow. Mocha has no coverage of its own; the person adds it. */
const NODE_TEST = {
  vitest:
    "vitest run --coverage.enabled --coverage.reporter=text --coverage.reporter=lcov --coverage.reportsDirectory=coverage",
  jest: "jest --coverage --coverageReporters=text --coverageReporters=lcov --coverageDirectory=coverage",
  mocha: "mocha",
} as const satisfies Record<Exclude<NodeProject["testRunner"], "node">, string>;

/** Node's runner does not create the directory for its report and crashes without it. */
const NODE_TEST_STEPS = [
  "- run: mkdir -p coverage",
  "- run: node --test --experimental-test-coverage --test-reporter=lcov --test-reporter-destination=coverage/lcov.info",
];

function nodeSteps(project: NodeProject): string[] {
  const { packageManager } = project;
  const exec = NODE_EXEC[packageManager];
  const steps = [...nodeSetup(project), `- run: ${nodeInstall(project)}`];
  if (project.testRunner === "vitest" && !project.hasCoverageProvider) {
    const add = { npm: "npm install --no-save", pnpm: "pnpm add -D", yarn: "yarn add -D" }[packageManager];
    steps.push(
      "# Vitest needs a coverage provider of its own version. Add it to package.json to drop this step.",
      "- run: |",
      `    version="$(${exec} vitest --version | sed -E 's|^vitest/([^ ]+).*|\\1|')"`,
      `    ${add} "@vitest/coverage-v8@$version"`,
    );
  }
  if (project.testRunner === "node") return [...steps, ...NODE_TEST_STEPS];
  return [...steps, `- run: ${exec} ${NODE_TEST[project.testRunner]}`];
}

function pythonSteps(project: PythonProject): string[] {
  const coverage = project.sourceDirs.map((dir) => `--cov=${dir}`).join(" ");
  return [
    "- uses: actions/setup-python@v7",
    "  with:",
    '    python-version: "3.x"',
    "- run: python -m pip install --upgrade pip",
    ...project.pipInstalls.map((args) => `- run: python -m pip install ${args}`),
    `- run: python -m pytest ${coverage} --cov-report=term --cov-report=xml:coverage.xml`,
  ];
}

export function workflowTemplate(identity: RepoIdentity, project: DetectedProject): string {
  const steps = project.language === "python" ? pythonSteps(project) : nodeSteps(project);
  return `name: Night Audit CI

on:
  push:
    branches: [${JSON.stringify(identity.mainBranch)}]
  pull_request:

permissions:
  contents: read

jobs:
  test-and-scan:
    runs-on: ubuntu-latest
    timeout-minutes: 15
    env:
      # The secrets context is not available in a step's \`if\`, so expose only whether it is set.
      HAS_SONAR_TOKEN: \${{ secrets.SONAR_TOKEN != '' }}
    steps:
      - uses: actions/checkout@v7
        with:
          fetch-depth: 0 # full history: SonarQube needs it for new-code detection
${steps.map((line) => `      ${line}`).join("\n")}
      - name: SonarQube Cloud scan
        if: env.HAS_SONAR_TOKEN == 'true'
        uses: SonarSource/sonarqube-scan-action@df8fcbf68e4d0aa897a60b23717c13dec6bfe079 # v9.0.0
        env:
          SONAR_TOKEN: \${{ secrets.SONAR_TOKEN }}
`;
}
