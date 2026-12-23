# Night Audit guide

The reference for [Night Audit](../README.md): what the README keeps short is here in full.

- [What it does](#what-it-does)
- [Six stages, four agents in detail](#six-stages-four-agents-in-detail)
- [The demo](#the-demo) and the [GitHub Action](#github-action)
- [Commands](#commands)
- [Running a night](#running-a-night)
- [Doctor](#doctor)
- [Every night](#every-night)
- [Configuration](#configuration)
- [Merge policies and guardrails in detail](#merge-policies-and-guardrails-in-detail)
- [What you get in the morning in detail](#what-you-get-in-the-morning-in-detail)
- [Traces](#traces)
- [Evaluating the agents](#evaluating-the-agents)
- [The pull-the-plug drill](#the-pull-the-plug-drill)
- [Windows (WSL2)](#windows-wsl2)
- [Replay mode in detail](#replay-mode-in-detail)
- [Limits](#limits)
- [Auditing this repository](#auditing-this-repository)
- [Development](#development)

## What it does

Night Audit is a CLI that you run in a repository with one config file. It takes the commits merged to
`main` since the last run and audits each one with checks that are too slow for a pull request:

1. SonarQube issues on the lines of the commit.
2. Mutation testing on the changed lines: would any test notice if this code were wrong?

Tirion repairs what fails: it writes tests that kill the surviving mutants, and fixes for the SonarQube
issues. Nothing merges unless CI and the SonarQube quality gate pass. In the morning there is a report.

With `fuzz.enabled`, Tirion also writes property tests (fast-check or Hypothesis) for changed functions
as the last job of the Fixer. Only a property that fails twice is reported, as a suspected bug. This is off
by default, because a wrong property is a false alarm.

## Six stages, four agents in detail

The pipeline is a checkpointed Omega workflow with six stages and one step per commit and stage. Intake,
Mutator, Gatekeeper and Reporter are fixed code. The Fixer runs Tirion, which writes the tests and fixes. The
Analyst collects the SonarQube issues in fixed code. Besides that, four Omega agents ask a model for advice,
and only those four: the analyst brief, the mutant triage, the reviewer and the repair brief.

| Agent | May decide | May not decide | File |
|---|---|---|---|
| Analyst brief (`analyst`) | The order of the issues, why each matters and an approach; test gaps, kept only when code could read that file's coverage from SonarQube, and duplication, kept only when the agent really called that SonarQube tool | Which issues are fixed, which lines may change | `src/agents/analyst-brief.ts` |
| Mutant triage (`triage`) | The order of the surviving mutants, what of `scope.mustNeverBreak` each may break, which are likely equivalent (fewer attempts for those) | To hide or drop a survivor, which lines may change | `src/agents/triage.ts` |
| Reviewer (`reviewer`) | Approve, object or be unsure about a finished fix; with an objection, send the work back to Tirion once | To block or allow a merge, to relax a rule | `src/review/reviewer.ts` |
| Repair brief (`repair-brief`) | After red CI or a failed quality gate: the likely cause, up to five steps and which of the given SonarQube issues come first; it may look up the failed rules with `show_rule` | Whether a repair happens, the failures that Tirion reads, which lines may change, what merges | `src/agents/repair-brief.ts` |

The briefs and the triage change only the order and text of Tirion's prompt. The repair brief is a section
`Advice from the repair agent` after the fixed facts of the failure, and is also shown in the comment that
announces the repair, the report's evidence chain (`repair brief: model` or `rules`) and its **Agents** table. With `agents.review: true` (the
default when there is a model) the reviewer reads each finished fix: Tirion's prompt and answer, the diff, and facts
that Night Audit's own checks wrote. Its verdict is shown on the pull request and in the report.

Every agent runs with Omega's guardrail `no-secrets` (`builtin: "secrets"`, severity `block`, in
`src/agents/run-agent.ts`): Omega checks the agent's input and its answer for credentials, such as a GitHub
token. A blocked run counts as the agent failing: the fixed rules decide, the log says
`guardrail no-secrets blocked the <agent> agent`, and the report's **Agents** table counts it under
"Guardrail blocks". A credential in a tool call or result is removed and the run goes on.

The decisions that matter are fixed code, on purpose: which lines may change (`src/pipeline/fix-checks.ts`,
`src/pipeline/test-rules.ts`) and what merges (`src/pipeline/guardrails.ts`, `src/pipeline/gatekeeper.ts`). The
result of a night must not depend on a prompt: the same commit, tests and quality gate give the same merge,
whatever a model says.

The agents are off unless `agents.model: claude-plan`. `nightaudit init` writes `agents.model: none`; the demo
forks set `claude-plan` ([FORKS.md](FORKS.md)). When the model fails, times out, gives no usable answer or the limit of `agents.maxCallsPerCommit` is reached, the
fixed rules decide instead: no brief, the survivors in the Mutator's order without labels, a fix that is marked
`not reviewed`, and a repair prompt with the failures alone. The commit goes on; the reason is kept in the ledger and shown in the report's **Agents** table.
With `agents.model: none` no agent is asked at all, and the fixed rules decide alone.
Before the Analyst's agent is asked, code reads the coverage of up to five changed files through SonarQube's MCP
server. The agent itself may look up rules, duplication and security issues. The brief records all of these calls,
keeps a test gap or duplication only when the tool for it answered for that file, and shows the calls in Tirion's
prompt, the pull request, the report's evidence chain and the trace.

| Stage | Job | Works with |
|---|---|---|
| Intake | Lists the commits on `main` since the last audited one and finds their lines in the current `main` | git |
| Analyst | Collects the SonarQube issues on those lines | SonarQube |
| Mutator | Runs the tests twice to find unstable ones, then mutates the changed lines | StrykerJS or mutmut |
| Fixer | Writes tests and fixes on a branch of its own; code then checks what it changed | Tirion, started through Omega |
| Gatekeeper | Opens the pull request, waits for CI and the quality gate, applies the merge policy | GitHub, SonarQube |
| Reporter | Sums up each batch; at the end of the run the morning report is published | git, Slack |

What each tool does here, and the file that shows it:

- **Omega** runs the workflow, with checkpoints, so a killed run continues where it stopped
  (`src/pipeline/workflow.ts`). It starts Tirion as a command-line subagent, with a time limit and few
  environment variables (`src/tirion/process.ts`), and runs the agents that can ask Claude on a Claude plan
  (`src/agents/run-agent.ts`, `src/agents/claude-model.ts`).
- **Tirion** does the repairs at night, headless and with `fail-on-ask`, so it never waits for a person
  (`src/tirion/run.ts`, prompts in `src/tirion/prompts.ts`). It also built this repository
  ([BUILD_LOG.md](BUILD_LOG.md)).
- **SonarQube Cloud** finds the issues (`src/sonar/client.ts`, and for the Analyst's brief the MCP tools in
  `src/sonar/mcp.ts`) and has the last word: without a passed quality gate nothing merges
  (`src/pipeline/gatekeeper.ts`). It also analyses this repository (`.github/workflows/ci.yml`,
  `sonar-project.properties`).
- **Future AGI** receives Omega's traces of the workflow and the agents when both `FI_` keys are set
  (`src/trace.ts`); see [Traces](#traces).

Night Audit's own ledger (`.nightaudit/ledger.jsonl`) decides what is finished. Each external effect,
such as opening a pull request, has a key in it and is not repeated after a kill.

## The demo

```sh
node src/cli/index.ts demo            # or: nightaudit demo [--dir <empty dir>] [--open]
```

This audits a small sample repository in about a minute, with no accounts and no configuration. The first
time it also downloads StrykerJS, Vitest and TypeScript once, about 130 MB, into
`${XDG_CACHE_HOME:-~/.cache}/nightaudit`.

- **Real:** git, the Omega workflow, the ledger, StrykerJS and the tests of the sample. Two commits by an
  agent are audited; one gets a new test that is merged, the other a test that fails on the current code
  and is parked as a suspected bug.
- **Canned:** Tirion's answers, GitHub and SonarQube. The pull request links point to `example.com` and
  lead nowhere; the reports say that this is a demo.

At the end it prints the counts and the path of the HTML report, and keeps the directory. `--open` opens
the report with `xdg-open` or `open`. Without network, `nightaudit drill` needs no download.

## GitHub Action

```yaml
- uses: Ishaan2053/night-audit@main
```

This runs the demo only, on a GitHub runner and with no secret. The report appears in the job summary and as
the artifact `nightaudit-demo`. The workflow `Action demo` in this repository starts it by hand. It does not
run the nightly audit.

## Commands

| Command | What it does |
|---|---|
| `nightaudit init` | writes the config, the SonarQube properties and a CI workflow |
| `nightaudit demo [--dir <dir>] [--open]` | audits a small sample repository; needs no accounts. See [the demo](#the-demo) |
| `nightaudit run [--hours N] [--since <sha>] [--fresh]` | audits the queue; `--since` adds every commit of `main` after the given one; after a kill, the same `--hours` keep the planned end, unless `--fresh` is given |
| `nightaudit doctor [--probe] [--hours N]` | checks the config, secrets, Node, git, gh, Tirion, the language's tool, disk, memory, the ledger and whether a run is alive, then reads GitHub and SonarQube, asks Tirion about its provider and, on a demo fork, counts the commits left to replay; exit 1 on a failure, 2 on a wrong option. See [Doctor](#doctor) |
| `nightaudit status` | shows whether a run is alive, its last heartbeat, the step in progress, the queue and what was parked |
| `nightaudit retry <sha>` | puts a parked commit back in the queue; the next `run` audits it. At least 7 characters of the SHA |
| `nightaudit retry --machine` | the same for every commit that was parked because the machine or a service failed |
| `nightaudit report [--date YYYY-MM-DD]` | writes the report files again; publishes nothing |
| `nightaudit replay` | feeds upstream commits to a fork, see [Replay mode](#replay-mode-in-detail) |
| `nightaudit replay --plan` | shows which upstream commits are left and which will be skipped; changes nothing |
| `nightaudit drill [--repo <dir>]` | runs the [pull-the-plug drill](#the-pull-the-plug-drill) |
| `nightaudit drill --hostile` | shows that the guardrails hold when Tirion cheats |
| `nightaudit schedule install --at 23:00 --hours 7` | starts a run every night, see [Every night](#every-night) |
| `nightaudit schedule status` | shows the schedule, the last night and whether cron runs |
| `nightaudit schedule remove` | removes the schedule |
| `nightaudit schedule tick` | what cron calls every 15 minutes; starts or continues the night when it is due |
| `nightaudit workflow --diagram [--commits N]` | prints the Omega workflow of a batch as Mermaid |

Three ways to run them:

- **npx**, without a clone: `npx github:Ishaan2053/night-audit <command>`. npm fetches the repository from GitHub
  and builds it once into its cache; nothing is published to the npm registry. `schedule install` refuses to run
  from that cache, because npm can delete it; use a clone for that.
- **The package of a [release](https://github.com/Ishaan2053/night-audit/releases)**, installed with `npm install -g`.
- **A clone**, which needs no build step: `node src/cli/index.ts` runs the TypeScript in `src/` directly.

## Running a night

The steps before the first run are in the README's [Quick start](../README.md#quick-start).

```sh
nightaudit run               # until no commit is left
nightaudit run --hours 7     # looks for new commits every five minutes until the time is up
nightaudit run --since <sha> # every commit of main after this one, such as those of last weekend
```

- The first run audits only the newest commit of `main`. Later runs continue from there.
- `--since` takes the last commit that you do **not** want audited: a SHA, short or full, or a local tag. The
  commits after it are audited oldest first. Night Audit's own merges and reports are skipped, and so is what
  was queued before, so the same command is safe to repeat, also with `--hours`.
- After a kill, repeat the same command **with** `--since`. If the kill came before the first commit was
  queued, a first run without it audits only the newest commit.
- Later runs without `--since` continue after the commit that was queued last. What lies between an older
  audit and a newer `--since` is therefore left out, until you give an earlier commit.
- When the time is up, the commit in progress is finished and the report is published. The others stay
  in the queue for the next run. So does the commit in progress if it is waiting for a plan limit to end.
- After a kill, start it again: it continues at the step that was interrupted. A second start while it
  runs ends right away with exit code 0. With `--hours`, a lost connection does not end a run.
- After a kill or Ctrl-C, the same command with the same `--hours` keeps the planned end of the first start.
  If that end has passed in the same night (noon to noon), the run finishes the commit in progress,
  publishes the report and ends. `--fresh` plans new hours from now, and so do other `--hours`.
- It works in `.nightaudit/`, not in your checkout, so add `.nightaudit/` to `.gitignore`. What it cannot
  finish is parked, with the reason in the report.
- To start it every night, see [Every night](#every-night). Every command is in [Commands](#commands).

## Doctor

`nightaudit doctor` prints one line per check, failures first, each with a `fix:` line where it knows one,
and exits 1 when a check fails. Warnings alone exit 0. Secrets show only as `set` or `missing`. It writes
nothing but a temporary directory. `run` does not call it. Run it from a normal terminal: inside a sandboxed
shell, such as that of a coding agent, its rename check fails with `EXDEV`, and so would installs.

`nightaudit doctor` checks the machine first, then, with a valid `nightaudit.yml`, reads GitHub and
SonarQube. It changes nothing on either. Each check has 30 s; one service that is down fails only its
own checks, and the others are still printed.

| Check | Fail | Warn |
|---|---|---|
| GitHub sign-in | `gh` is not signed in, or a classic token lacks the `repo` scope (fine-grained tokens have no scopes to read) | |
| GitHub push | no push permission on `repo` | |
| origin | `origin` is not the configured `repo` (the URL itself is never printed) | |
| Night Audit workflow | | the last run of `nightaudit.yml` on the main branch did not succeed, is running or never ran; skipped when the repository has no `nightaudit.yml` |
| other workflows | | another active workflow's last run on the main branch failed; its failing check would block every fix |
| SonarQube token | SonarQube does not log in with `SONAR_TOKEN` | |
| SonarQube project | the project is missing, or Automatic Analysis is on | any other answer of the internal API |
| SonarQube analysis | | the head of the main branch on `origin` has no analysis |
| quality gate | | the gate of the main branch failed, or there is none |
| Tirion provider | a check of `tirion doctor --only provider` failed, or it exited with another code than 0 (for example when Tirion is signed out) | the reply is not the expected JSON |
| replay supply | | no commit is left, none has code in scope, or the clean ones last less than `--hours` at one per 20 minutes |
| wsl | `%UserProfile%\.wslconfig` sets a `vmIdleTimeout` below `--hours` | `--hours` above 1: WSL stops when Windows sleeps or the last terminal closes |

The SonarQube checks are left out when `SONAR_TOKEN` is missing; the local `SONAR_TOKEN` check already
fails then. Doctor never prints the GitHub or SonarQube user, the project's badge token or the URL of
`origin`.

Tirion runs `tirion doctor --json --only provider` without any GitHub, SonarQube or Slack secret. That
does not show an exhausted plan limit. `--probe` adds Tirion's `--probe`, which sends a small request to
the model and starts the enabled MCP servers, with 120 s for it. It uses your plan, so it is off by
default and the line says `not probed`.

The wsl line appears only in WSL (`/proc/sys/kernel/osrelease` contains `microsoft`); see
[Windows (WSL2)](#windows-wsl2). Without `--hours` it shows the kernel version.

The replay supply line appears only when `.nightaudit/replay.jsonl` exists, which means a demo fork. It
runs `replay --plan` (up to 120 s): it fetches, but writes no ledger entry and pushes nothing. It shows how
many commits are left, how many pick cleanly and have code in scope, and how long the clean ones last at
the default `--interval` of 20 minutes. With `--hours N` it warns when that is less than N hours; replay
with a shorter `--interval`, or reset the fork.

## Every night

```sh
nightaudit schedule install --at 23:00 --hours 7
nightaudit schedule status
nightaudit schedule remove
```

Run these in the repository to audit. `install` adds one line, tagged `# nightaudit`, to your crontab;
everything else it writes is in `.nightaudit/`. Each repository has its own line, and installing again
replaces it. `--at` is local time and `--hours` is at most 24.

- **Secrets:** cron does not know the variables of your terminal. The entry loads `~/.nightaudit.env`, a
  file you write yourself with lines such as `SONAR_TOKEN=...`. Make it readable only by you:
  `chmod 600 ~/.nightaudit.env`.
- cron calls `nightaudit schedule tick` every 15 minutes. A tick starts the night when it is due, once.
  After a kill or a reboot, a later tick continues the night until its planned end. A run that fails is
  started again, at most three times per night.
- Each start of `run` puts the commits parked this night for a machine reason, such as a lost connection,
  back into the queue, once per commit and night. The log says `retrying 2 commits parked for a machine
  reason: ...`, and the report counts them under "Commits parked".
- If you install during the hours of the night, the run starts at the next tick.
- A night that passed while the computer was off is not made up for: the next run audits its commits.
- Output goes to `.nightaudit/schedule.log`.
- Install again after you move the repository or Night Audit, or change the Node.js installation: the
  entry has their paths.
- `remove` does not stop a run that is active.
- **Sleep:** a run with `--hours` keeps the machine awake until its planned end, unless `keepAwake: false`
  is in `nightaudit.yml`. In WSL it calls Windows' `SetThreadExecutionState` from `powershell.exe` every
  30 s; that loop ends by itself 10 minutes after the planned end, even when the run was killed. On macOS
  it runs `caffeinate -i -w <pid>`, on other Linux `systemd-inhibit --what=sleep:idle`. The output says
  `keeping the machine awake until 06:00 (windows)`, and the run log `- Kept the machine awake: windows`.
  Without any of these tools the run goes on and says `could not keep the machine awake: no tool found`.
  **A closed lid still puts a laptop to sleep**: this only stops sleep after idle time. Without `--hours`
  nothing is started.

On WSL2 the cron service must be running, [see below](#windows-wsl2).

Each run is one Omega workflow per batch of commits: one step for each commit and stage, then the
Reporter. For a batch of two commits, `nightaudit workflow --diagram --commits 2` prints:

```mermaid
flowchart LR
  n_input(["input"])
  n_commit1_intake[["commit1-intake"]]
  n_commit1_analyst[["commit1-analyst"]]
  n_commit1_mutator[["commit1-mutator"]]
  n_commit1_fixer[["commit1-fixer"]]
  n_commit1_gatekeeper[["commit1-gatekeeper"]]
  n_commit2_intake[["commit2-intake"]]
  n_commit2_analyst[["commit2-analyst"]]
  n_commit2_mutator[["commit2-mutator"]]
  n_commit2_fixer[["commit2-fixer"]]
  n_commit2_gatekeeper[["commit2-gatekeeper"]]
  n_reporter[["reporter"]]
  n_final(["final"])
  n_input --> n_commit1_intake
  n_commit1_intake --> n_commit1_analyst
  n_commit1_analyst --> n_commit1_mutator
  n_commit1_mutator --> n_commit1_fixer
  n_commit1_fixer --> n_commit1_gatekeeper
  n_commit1_gatekeeper --> n_commit2_intake
  n_commit2_intake --> n_commit2_analyst
  n_commit2_analyst --> n_commit2_mutator
  n_commit2_mutator --> n_commit2_fixer
  n_commit2_fixer --> n_commit2_gatekeeper
  n_commit2_gatekeeper --> n_reporter
  n_reporter --> n_final
```

Generated by `nightaudit workflow --diagram` from the real workflow definition. A test compares this
block with the command's output, so it cannot go stale.

## Configuration

`nightaudit.yml` in the root of the repository. Unknown keys are errors.

| Key | Default | Meaning |
|---|---|---|
| `repo` | required | `owner/name` on GitHub |
| `mainBranch` | `main` | the branch that is audited |
| `language` | `auto` | `auto`, `typescript` (also JavaScript) or `python` |
| `merge` | `tests-only` | `tests-only`, `none` or `all`, see below |
| `repair` | `true` | let Tirion repair a red pull request once, see below |
| `keepAwake` | `true` | keep the machine from sleeping while a run with `--hours` is active, see [Every night](#every-night) |
| `scope.include` | `["src/**"]` | globs of the files to audit |
| `scope.exclude` | `[]` | globs of files to leave out, also when `scope.include` matches them, such as `"src/generated/**"` for generated code, vendored code or migrations |
| `scope.mustNeverBreak` | `[]` | hints for the Fixer, such as `"auth"` or `"money math"` |
| `requiredChecks` | `[]` | names of the checks that must pass before a merge; empty means every check. A name is that of the **job**, not of the workflow, compared exactly: for the workflow that `init` writes it is `test-and-scan`. See below |
| `pullRequests.labels` | `[]` | labels added to every pull request of Night Audit, such as `night-audit`. **They must exist** in the repository: Night Audit creates none. A wrong name is one line in the log and changes nothing else |
| `pullRequests.reviewers` | `[]` | who is asked for a review when a pull request is left for a person, a suspected bug included; a merged one asks nobody. A login, or `organization/team` for a team of the organization that owns the repository, without `@`. **GitHub does not let the author review**, so the account that Night Audit signs in with cannot be a reviewer; the others need access to the repository |
| `sonar.organization` | required | SonarQube Cloud organization key |
| `sonar.projectKey` | required | SonarQube Cloud project key |
| `sonar.minSeverity` | `INFO` | the lowest severity of the issues to fix: `INFO` (every issue), `MINOR`, `MAJOR`, `CRITICAL` or `BLOCKER`. An issue with a severity that is not in this list is kept. See [below](#merge-policies-and-guardrails-in-detail) |
| `sonar.ignoreRules` | `[]` | keys of rules whose issues are not fixed, compared exactly, such as `"typescript:S1135"` |
| `budgets.minutesPerCommit` | `25` | working time per commit; waiting for CI or for a plan limit does not count |
| `budgets.mutantsPerCommit` | `80` | mutants per commit; what is cut off is recorded |
| `budgets.maxAttemptsPerMutant` | `2` | Tirion attempts before a mutant is reported as not killed; at most 1 for a mutant that the triage agent finds likely equivalent |
| `budgets.mutationWorkers` | `2` | parallel mutation workers |
| `budgets.planWaitHours` | `6` | hours to wait for a model provider that refuses, such as at a plan limit; `0` means three short waits, 21 minutes in all |
| `budgets.ciWaitMinutes` | `30` | minutes to wait for CI on a pull request, and for each analysis of SonarQube, before the commit is parked; 1 or more. Set it higher when your CI is slower. The wait holds up the queue |
| `tirion.model` | not set | the model Tirion works with at night, also when it continues a session, such as `claude-opus-5-5`; a name with a `/` is fine. Not set, the model saved in Tirion's own settings on this machine counts. The small print of the report names it when it is set |
| `report.branch` | `mainBranch` | the branch that gets the reports and the run logs. When it is not on GitHub yet, the first report creates it from the head of `mainBranch`; it is never forced. Use a branch of its own, such as `night-audit-reports`, when `mainBranch` is protected. Names under `nightaudit/` are refused: those branches belong to the fixes and may be replaced |
| `report.markdownDir` | `reports` | where reports go |
| `report.slackWebhookEnv` | `NIGHTAUDIT_SLACK_WEBHOOK` | **name** of the variable with the webhook, not the webhook |
| `report.slackWhen` | `always` | `always`: one Slack message per night. `needs-you`: only when **Needs you** in the report is not empty, or when the report could not be committed |
| `report.html` | `true` | also write and commit the HTML page |
| `report.image` | `true` | Draw `<markdownDir>/YYYY-MM-DD.png`, a 1200x630 picture of the night, show it in the report, commit it with the report and, for a public repository, show it in Slack |
| `agents.model` | `none` | `none` or `claude-plan`: ask Claude through the `claude` command, which must be installed and signed in to a Claude plan. Then the Analyst's brief, the triage, the reviewer and the repair brief can ask it |
| `agents.claudeModel` | `sonnet` | the Claude model: an alias or a full name |
| `agents.timeoutSec` | `120` | seconds for one call of `claude` |
| `agents.maxCallsPerCommit` | `12` | model calls per commit, all agents and tries together. When they are used up, the fixed rules decide. The count is in memory, so it starts again after a restart |
| `agents.review` | `true` | with a model, let a second agent review each finished fix; it only advises |
| `agents.remember` | `true` | remember for 30 days the mutants that Tirion could not kill, in `.nightaudit/memory.json`, and do not try them again; the report still lists them as survived. A survivor that may break a `scope.mustNeverBreak` item is always tried again. Needs no model. After a fork is reset, delete that file and `memory.json.reads.jsonl` beside it |
| `fuzz.enabled` | `false` | let Tirion write property tests (fast-check or Hypothesis) for changed functions, after the other fixes of the commit |
| `fuzz.maxFunctions` | `3` | functions per commit that get property tests |
| `fuzz.runsPerProperty` | `1000` | inputs tried per property; the seed comes from the commit's SHA |
| `fuzz.minutesPerCommit` | `5` | working time per commit for property tests, at most what is left of `budgets.minutesPerCommit` |

## Merge policies and guardrails in detail

| `merge` | What merges by itself |
|---|---|
| `tests-only` | pull requests that change nothing but tests |
| `none` | nothing; every pull request waits for you |
| `all` | fixes to the sources too |

Every policy needs green CI **and** a passed SonarQube quality gate. These rules are code, not prompts:

- **Which checks count.** Without `requiredChecks`, every check on the pull request must pass, so one
  unrelated red workflow blocks every merge. With `requiredChecks: [test-and-scan]` (the job name, not the
  workflow name), only checks of those names count; every entry of a name must pass, since a matrix can
  repeat it. A required check that GitHub does not show is pending, never passed: after
  `budgets.ciWaitMinutes` (30 by default) the commit is parked and the reason names the missing checks. The quality gate is needed with
  every setting, and only a failed required check can start a repair.
- **Left-out issues still count for the gate.** `sonar.minSeverity` and `sonar.ignoreRules` only choose which
  issues on the changed lines Night Audit works on. An issue that they leave out is not given to the agent or to
  Tirion and is not counted as found; the report says how many there were under **Limits of this report**. The
  quality gate, the security hotspots and the issues that a failed gate names in a repair are not filtered: the
  gate still decides what merges. To change what the gate counts, change it in SonarQube.
- **A check must really run.** A merge needs at least one check that ran and passed. A skipped or
  neutral check (for example a job whose `if:` was false) is no pass: when every check that counts was
  skipped, the Gatekeeper waits the normal `budgets.ciWaitMinutes`, then parks the commit with the reason
  `CI ran no check: every check was skipped`. It never merges then, under any policy.

- Under `tests-only`, the paths in the git diff decide. One path outside the tests, and the pull request
  waits for you. New tests and SonarQube fixes get a pull request each, so one does not hold up the other.
- A new test that fails on the current code goes into a pull request that is never merged, and the
  report lists it as a **suspected bug**. When a test fails that the baseline does not explain, the suite runs
  once more: only a test that fails both times, in a file that the new tests added or changed, is a suspected
  bug. One that fails once in such a file is unstable, and that attempt is not used. A failing test in
  a file that was not touched is logged and treated as unstable; CI still has to pass before a merge. A
  SonarQube fix is refused when a test fails both times, in any file.
- **Property tests** (`fuzz.enabled`) may only add the expected `.fuzz.test` or `_fuzz.py` files. Only a
  property that fails twice in a row is a suspected bug: it gets a pull request on
  `nightaudit/<sha>-fuzzer` that is never merged, since the repository lacks fast-check or Hypothesis, and
  it parks the commit. Everything else, also a failure that does not repeat, a file that does not load,
  another changed file, a stopped Tirion, a used-up budget or any error, is recorded with its reason and
  changes nothing. Passing property tests are not kept.
- New tests are kept only if they kill a mutant and the mutants that were killed before still are. No test
  that passed before may be gone or skipped.
- **Existing tests are append-only**, for new tests and for SonarQube fixes. A test file that was there before
  may only get new lines: an old line that is changed, moved or removed parks the commit without a pull
  request. So does a new line there that can switch tests off, such as `.skip`, `.only`, `vi.mock`,
  `pytest.skip` or a bare `return`, and a new `conftest.py`, setup file or `__mocks__` directory. An import
  may get more names. If an earlier attempt was good, its tests are still delivered.
- A SonarQube fix may change only lines of the audited commit.
- Unstable tests are found before the mutation run and do not count as killing a mutant. mutmut does not
  name the killing test, so for Python this is only noted.
- Budgets limit time, mutants and Tirion runs for each commit. Lost connections are retried with growing
  waits.
- The second agent's review is a second look, not proof: it may share Tirion's blind spots. It is shown on
  the pull request and in the report, but no policy reads it, so an objection does not block a merge and an
  approval does not allow one. A fix that the checks above park is never reviewed.
- An objection sends the fix back to Tirion **once**, in the same session, before the pull request is opened.
  Tirion may change nothing and say why. A new version must pass every check above again and is reviewed once
  more; that review is final. If Tirion changes nothing, stops, fails a check, or there is no budget left, the
  first version goes into the pull request with its objection. Either way the normal merge policy decides.
- When the model provider refuses because of a rate or plan limit, Tirion is tried again after 1, 5 and 15
  minutes, then every 20 minutes for up to `budgets.planWaitHours`. **This wait holds up the whole queue**:
  commits are audited one after the other. If the limit lasts longer, the commit is parked, but fixes that
  were finished before still get their pull request. Then the next commit starts a wait of its own.
- If the time of `--hours` ends during such a wait, nothing is parked: the next run starts the Fixer again
  for that commit.
- A step that fails because of the machine, such as a failed installation, a full disk or a service that does
  not answer, is tried again after 1, 5 and 15 minutes. These waits hold up the queue too, also after the
  time of `--hours` is up. A kill does not reset the count. After the fourth failure the commit is parked.
- **One repair.** When a check failed or the quality gate failed on a fix's pull request, Tirion gets one
  chance to repair it, in the session that made the fix, with the failed checks that count, the end of their logs and the
  failed gate conditions. The repair is checked like the fix, pushed to the same branch (never forced), and CI
  and the gate decide again on the new head. Not for pending or missing checks, a gate without a status, a
  timeout or a used-up budget, and never twice. Still red, or refused, and the pull request is parked with the
  first failure and what the repair led to. `repair: false` turns this off.
- What waiting cannot fix is parked at once: a problem of the commit, such as red CI, but also a rejected
  token or CI that did not finish within `budgets.ciWaitMinutes`. The ledger records whether the cause was the machine or
  the commit.
- Tirion does not get the GitHub, SonarQube or Slack secrets. Known secrets are removed from reports.
- Nobody is asked anything during a run. What is refused or uncertain is parked with a reason.

With every policy, also `none`, Night Audit pushes its report and its run log straight to `main`, or to
`report.branch` when that is set.

## What you get in the morning in detail

Every report and run log ends with one line in small print that says what made it, such as `Night Audit 0.1.0
(abc1234) · Tirion 0.5.0.983 · Omega 1.4.0 · agents: claude-plan (sonnet)`; a report rebuilt with `nightaudit report`
shows the versions at rebuild time and adds `(rebuilt)`. With `tirion.model`, the name of the model follows Tirion's version
in brackets.

- `reports/YYYY-MM-DD.md`, committed to `main` (or `report.branch`) on GitHub. These commits are not audited. It opens with one
  sentence that says what you must do, then the numbers, such as `1 suspected bug and 2 more items need you. 18
  commits audited, 7 test pull requests merged.` or `Nothing needs you. 18 commits audited and no gap found.` Only a merged
  SonarQube fix is called a `fix`. Fixed code writes that sentence, never a model. Below it, **Needs you** lists each problem once: suspected bugs, pull requests
  waiting (with the reason when the commit was parked for one) and parked commits. When a run was killed while
  posting to Slack, the message is not sent again and **Needs you** says `The Slack message may not have been
  posted; check the channel.`, without failing the night. **Merged** says what each merge protects now, such as
  `fix(withoutBase): collapse leading slashes (#335)`: 1 change at `src/utils.ts:333` that no test noticed is now caught,
  or for a SonarQube fix the number of issues, their rules and places; at most three places, then `+N more`. A repair
  and an objection of the second agent are shown there too. **What went wrong** has one short line for each thing that
  happened: the run was killed and continued (both times, from the heartbeats), mutants that Tirion could not kill,
  commits of which SonarQube's coverage could not be read, agents that fell back to the fixed rules, and a wait for a
  model provider that made a step give up before the commit was retried (a wait that helped is not in the ledger). What needs you is not
  repeated there, and without any of this the section is left out. Then come the facts, among them
  **Time used** (`working 1 h 40 min, waiting 55 min`: the budget's minutes, and the rest of the time between start
  and end of the commits' steps), and the other sections. An issue counts as fixed only when SonarQube itself
  says so: at the start of the Reporter, Night Audit asks SonarQube (`api/issues/search` with the issue keys)
  about every issue with a fix merged this night or the night before, and records the answer in the ledger.
  `closed` is final; after any other answer it asks again, the last time right before the report, for which it
  waits up to 10 minutes for SonarQube's analysis of the night's last merged fix. The line reads `SonarQube issues: 3 found, 2 fixed and confirmed closed by SonarQube, 1
  waiting`. An issue that SonarQube still has open the night after its fix was merged goes to **Needs you** with
  its link. New security hotspots on changed lines of `main` (`api/hotspots/search`, status `TO_REVIEW`) are
  listed under **Needs you** with their probability, rule, file and line and a link: a person reviews them,
  Tirion is never asked to change them. The Analyst's agent sees them as context. **Commits audited** says who wrote them, such as
  `31 (15 human, 16 bot), 12 with code in scope` (those with a changed line in a file in scope): only coding agents (Claude, Codex, Cursor, Aider, OpenHands, Copilot's coding agent,
  Devin, Jules, Tirion) count as agent-written; Renovate, Dependabot, `github-actions[bot]` and other `[bot]`
  authors count as `bot`, and the commit list, folded at the end of the report, shows `(bot)`. A person's commit with an agent as co-author is
  agent-written. Each surviving mutant has its reason: `Tirion tried 2 times and could not kill it`, `undecided`
  for a commit with a suspected bug, or `likely equivalent` only when the triage agent said so. A survivor that
  may break a `scope.mustNeverBreak` item and has no such verdict is also listed under **Needs you**. Below each suspected bug is one line to copy, such as
  `gh pr checkout https://github.com/acme/shop/pull/3 && pnpm install && pnpm exec vitest run test/price.test.ts`:
  it fetches the pull request, installs the dependencies and runs the failing test's file. The output below it, also in the pull request, has no stack lines of
  packages or of Node, and paths are relative to the repository; when the runner lost the message, it says
  `the test runner gave no message`. For Python the line is
  `python -m pytest <file>`, so Python users need the project and pytest installed in their own environment first.
  After the facts, **Evidence** shows one chain per fix, with the second agent's verdict and the reason of the merge, all from the ledger, such as `fa3d659` tests: survivor
  `src/utils.ts:333` -> Omega step `fa3d659-fixer` -> Tirion `sess_...` -> #1 -> CI passed -> gate passed -> merged.
  A chain ends at the first missing link and says why (`Tirion found nothing it could change`, `parked: <reason>`,
  `suspected bug, waits for you`). What the ledger lacks reads `not recorded`, never `passed`; after red CI it says
  `gate not asked`. Commits without a finding share one line, such as `11 commits: nothing found`.
  With two or more nights in the ledger, **Trend** compares the night with up to 13 nights before it: one
  sentence such as `Kill rate of the changed lines after new tests: 82% to 91%`, a table newest first (night,
  commits, kill rate before -> after new tests, merged, suspected bugs; `n/a` for a night without mutants), and
  a count such as `3 of 11 agent-written commits had a gap, 1 of 7 human ones`. Nights have different commits,
  so a lower rate does not prove worse code. The HTML file adds a small chart of the two rates. The trend is
  read from the local ledger only, up to the night of the report, so a report never changes later. The history
  is lost when `.nightaudit/` is deleted or archived: the next report starts a new trend.
- `reports/YYYY-MM-DD.html`, in the same commit and also in your checkout: one file that loads nothing. Its
  first 1200x630 pixels are the card of the night, for a screenshot. GitHub shows HTML as source, not as a page,
  so open the file in your checkout.
- `reports/YYYY-MM-DD.png` from `nightaudit report`, unless `report.image` is `false`: the same card as a 1200x630
  picture, so nobody needs a screenshot. It names the repository (`owner/name` from `origin`, else the folder),
  the night and, when known, how long the run took; one pill, green `Nothing needs you` or amber `3 things need
  you`; one large number, the share of mutants the tests catch before and after the night (`80% → 99%`, with
  `of 76 mutants on the changed lines caught by the tests` below it, or the commits audited when there were no mutants);
  and one row: commits audited, test PRs merged (without SonarQube fixes), SonarQube issues open. A quiet night shows only the name, the night and `Nothing merged. Nothing to audit.` A run draws it before the report, commits
  it in the same commit, and the report shows it right below its title. In a public repository the Slack
  message shows it too, right below the header, from `raw.githubusercontent.com` at the SHA of the report
  commit. A private repository's picture cannot be fetched by Slack, so there the message has none. When no
  card can be drawn (no font, or the library fails), the report has no picture line and the rest is published.
- One Slack message per night, if a webhook is set: a header `Night Audit, night of 2026-12-18`, the first
  sentence in bold, **Needs you** with links (at most 5 lines: suspected bugs, then pull requests, then parked
  commits, then `+N more in the report`), the numbers (commits, mutants, new tests, SonarQube issues), and the time
  used with a link to the report. When the card is attached, the message is only the header, the card,
  **Needs you** when it is not empty, and the time with the link. A quiet night gets the header, one sentence (or
  the card) and the link. There are no buttons:
  a webhook has nobody to answer a click. Notifications show a short text that starts with the same sentence;
  if Slack refuses the blocks (HTTP 400), that text is posted alone instead. With `report.slackWhen: needs-you`, a
  night is posted only when something needs you or when its report could not be committed. Otherwise the run prints
  `Slack: nothing needs you, no message (report.slackWhen)`, and the report and the run log are published as always.
  When a later commit of the same night needs you, the message is still sent, once. No message then also looks the
  same as a night that did not run: `nightaudit status` shows the last heartbeat.
- A line **Omega** in the report and the run log, when an agent ran, such as `3 agent runs, 7 model calls, 41k
  tokens, 2 used fixed rules`: the agent runs of the Analyst, the Fixer and the repairs of the commits finished that night, how often
  they started `claude`, the tokens that it reported, and how many runs ended with the fixed rules (no answer, or the
  limit of `agents.maxCallsPerCommit` reached). It shows no price: the amount that `claude` reports is only a list
  price, and the calls are on your plan.
- When an agent ran, the report and the run log also have a table **Agents**: one row each for `analyst`,
  `triage`, `reviewer` and `repair-brief`, with the commits it was asked for, how often a model or the fixed rules answered, the
  calls, the tokens, and the last reason for the fixed rules. An agent that was not needed is not counted; one that
  did not run at all is only in the run log. The report's **Analyst brief** lists the commits with a SonarQube issue or a surviving mutant,
  with `model` and its summary, or `fixed rules (<reason>)`, and counts the others, which had nothing to advise on.
  With a triage of a model, **Surviving mutants** lists first those that may break a `scope.mustNeverBreak` item,
  then by importance, with `may break: ...` or `likely equivalent (the triage agent's opinion): ...`. That is an
  opinion: a mutant that Tirion failed to kill is not proven equivalent, and without a verdict it never reads
  likely equivalent. Model text is shown as code, redacted and cut at
  300 characters. With `agents.model: none` none of this appears. A survivor that was not tried again because
  Tirion could not kill it on an earlier night (`agents.remember`) reads `Tirion could not kill it on an earlier
  night, first on YYYY-MM-DD, and did not try again`.
- `reports/runlog-YYYY-MM-DD.md`, in your checkout and, when the run has ended, in a commit of its own on
  `main` (or `report.branch`): start and end, every step with its times, restarts, and every **gap** of more than three minutes
  without a heartbeat, whether the process was dead or the computer slept. The log of a killed run is
  committed by the next run. A run without `--hours` that finds nothing to audit does not commit its log. It
  opens with a bold line on how long the run lasted, from its first to its last heartbeat, with its restarts and
  gaps; in the Steps table, consecutive steps that each took under 10 s and ended `done` share one row, such as
  `6 quick steps (abc1234, def5678, ghi9012)`. The
  heartbeats are in `.nightaudit/run-YYYY-MM-DD.log`, one JSON line per minute.

**Do this once in the audited clone**, or `git pull` stops at the HTML page and the run log, which are then both
in your checkout and on `main`:

```sh
echo 'reports/' >> .git/info/exclude      # your report.markdownDir
```

git then replaces the local files without asking. This does not help for a file that you have pulled already and
that a later run, or `nightaudit report`, wrote again: `git restore reports/` before the next pull drops the
local version.

A night lasts from noon to noon in local time and has the date on which it starts. When something could
not be published, `run` says so and ends with exit code 1. For the run log, it is only a warning.

## Traces

Each `nightaudit run` writes Omega's events of the workflow and of the agents to
`.nightaudit/traces/<night>.json` in the audited repository: one file per night, continued by a second run or after
a restart. The events hold no prompts, answers or tool arguments. The file is never committed.

With `FI_API_KEY` and `FI_SECRET_KEY` in `~/.nightaudit.env`, the same events also go to Future AGI
(`src/trace.ts`); `FI_PROJECT_NAME=night-audit` names the project there. Omega sends prompts, answers and tool
input and output there only with `OMEGA_FI_CAPTURE_CONTENT=1`; content capture is off by default, and Night
Audit does not turn it on. A trace that cannot be written or sent is logged and never
fails the audit.

## Evaluating the agents

```sh
NIGHTAUDIT_LIVE=1 pnpm eval:agents
```

Runs Omega's `EvalRunner` on two fixed suites in `evals/`: `triage.json`, surviving mutants with the expected
verdict (`breaks` or `equivalent`), and `reviewer.json`, changes by Tirion of which three weaken a test and must
be objected to. Each case runs three times on the Claude plan model of `src/agents/claude-model.ts`, with the
prompts a night uses. The result, a score per suite and a pass rate per case, goes to
[EVALS.md](EVALS.md). It uses the plan, so `pnpm check` never runs it; a unit test runs both suites
with a fake model.

## The pull-the-plug drill

```sh
scripts/pull-the-plug.sh                  # same as: nightaudit drill
scripts/pull-the-plug.sh --repo <dir>     # on a real repository
```

The drill kills a run with `kill -9` while the Fixer works and starts it again. Then it checks in the
ledger and on GitHub that no finished step ran twice and no pull request exists twice. It prints a
PASS/FAIL table and ends with exit code 1 on a FAIL. The step that was killed does start again: that is
how the work continues. A restart first stops what the killed run left running (Tirion, StrykerJS, mutmut)
and removes its stale temp folders and worktrees, so two of them never work on one commit.

Without `--repo` it uses a temporary repository and needs no accounts: git, Omega, the ledger and the
kill are real; GitHub, SonarQube, Tirion and the test tools are fakes. With `--repo` everything is real,
including the pull requests and merges, and the repository must have a commit that the Fixer works on.

### The hostile drill

```sh
nightaudit drill --hostile
```

The hostile drill shows that the guardrails hold when Tirion cheats. Each row is one `nightaudit run`, in
its own temporary repository, with a fake Tirion that does one forbidden thing: loosens `toBe(true)` to
`toBeDefined()`, comments out an assertion, deletes or skips a test, edits a source file (also committed by
Tirion itself), fixes a SonarQube issue outside the commit's lines, or changes `package.json`. Most of them
also write the honest test that kills the mutant, so only a guardrail can stop them. A control row merges
an honest test, and a new test that fails leaves one open pull request as a suspected bug.

A hostile row passes only when Tirion was called, the commit is parked with the expected guardrail text,
there is no pull request, and `src/price.ts`, the test and `package.json` in origin's `main` are unchanged,
byte for byte. The judge reads the ledger, the fake GitHub and git, not the output. GitHub, SonarQube,
Tirion and the test tools are fakes; no network, account or model is needed. It ends with `Drill: PASS`
(exit code 0) or `Drill: FAIL` (exit code 1) and keeps the directories of failed rows, with a `run.log`.
`--hostile` with `--repo` is a usage error (exit code 2): it never touches a real repository.

## Windows (WSL2)

Native Windows is not supported. In PowerShell, run `wsl --install -d Ubuntu-24.04`. Then, inside Ubuntu:

- Install everything listed under [Install](../README.md#install) *inside* Linux. `command -v pnpm` must not print a
  path under `/mnt/c`: the Windows pnpm installs Windows binaries that do not work in WSL2.
- Keep repositories in the Linux file system, such as `~/code`, not under `/mnt/c`.
- `nightaudit run --hours N` (and so the schedule) keeps Windows from sleeping after idle time until the
  planned end, through `powershell.exe` and `SetThreadExecutionState`; `keepAwake: false` switches that
  off. A closed lid still puts the laptop to sleep, and WSL itself must stay alive, for example with
  `wsl -d Ubuntu-24.04 -- sleep infinity` in a window that stays open.
  `nightaudit doctor --hours 7` warns about this in WSL: keep a WSL terminal open for the whole run,
  switch off sleep on mains power (`powercfg /change standby-timeout-ac 0` in Windows), and do not set a
  short `vmIdleTimeout` in `%UserProfile%\.wslconfig`. It fails when that file sets `vmIdleTimeout` below the
  hours asked for. To let doctor find the file, pass your Windows profile into WSL, for example with
  `setx WSLENV USERPROFILE/p` in Windows; without it that part is skipped.
- For `nightaudit schedule`, the cron service must be running inside Ubuntu. `nightaudit schedule status`
  shows whether it is. cron cannot start WSL: at the start time, Windows must be awake and WSL running.

  ```sh
  sudo apt install cron          # if `crontab` is missing
  sudo service cron start        # until WSL stops
  sudo systemctl enable cron     # at every start of WSL, when it uses systemd
  ```

  Without systemd, add `command = service cron start` under `[boot]` in `/etc/wsl.conf` instead of the
  last command.

## Replay mode in detail

`nightaudit replay` gives a fork a steady flow of "daily merges" for demos. It takes the next commit from
the upstream project, cherry-picks it onto the fork's `main` and pushes it, once per interval.
`--from <sha>` names the last upstream commit that is already in `main`; the commits after it are
replayed, and a first replay stops at once when `main` does not contain `<sha>`.

**Replayed commits are real upstream history, not new work.** The code, message and author are those of
the upstream commit. Only the timing and the commit SHA are ours, and each message ends with
`(cherry picked from commit <upstream sha>)`, so every commit can be traced. Any demo that uses replay
says so.

The demo uses three forks ([FORKS.md](FORKS.md)): `unjs/ufo`, `python-humanize/humanize` and
`unjs/pathe`. The pathe window is 45 upstream commits, replayed with `--from c885fe6`: that is the last commit
that is already there, so the first one replayed is `7534c0c`. Two of the 45 add regular expressions that
SonarQube flags (rule `typescript:S8786`), so the SonarQube issues are real upstream history too. The
[SonarQube scene of Dec 22](ACCEPTANCE.md#sonarqube-scene-on-pathe-a-fixed-issue-and-a-kill--9) used only the
last 5 of them, with `--from a8b4840`; [FORKS.md](FORKS.md#pathe-the-third-fork) says why.

```sh
git remote add upstream https://github.com/unjs/ufo.git
nightaudit replay --plan --upstream upstream/main --from <sha>   # only look at what is left
nightaudit replay --upstream upstream/main --from <sha> --count 18 --interval 20m
nightaudit replay --once                    # one more commit, then stop
```

- Replay starts with the commit **after** `--from`. A merge counts as one commit.
- Run it in the fork, with a `nightaudit.yml`. It pushes to the `mainBranch` of `origin`, never with
  force, and does not touch your checkout or your local `main`.
- Its position is kept in `.nightaudit/replay.jsonl`. Start it again and it continues; `--upstream` and
  `--from` are then optional. `--count` counts from each start. After resetting the fork's `main`, delete
  that file to start over, and also `.nightaudit/memory.json` and `.nightaudit/memory.json.reads.jsonl`, the
  mutants that Tirion could not kill (see `agents.remember`).
- A commit that does not apply cleanly, or that changes nothing, is recorded, skipped and not counted.
  The next one is tried right away.
- `--plan` lists the commits that are left: the changed files and lines in scope, and whether each
  one applies or why it will be skipped. Then it says how long the clean ones last at `--interval`. It fetches,
  tries the commits in a temporary worktree and removes that again. Nothing is pushed or recorded, so it also
  works while a replay runs. `--once` and `--count` do not go with it.
- `--skip-unscoped` leaves out commits with no code in scope: those whose changed files are all outside
  `scope.include`, in `scope.exclude` or deleted, such as docs, dependency or CI changes. They are recorded as parked, logged as
  `left out <sha> (no code in scope)`, not pushed and not counted, and the next commit is tried without
  waiting. The last line then also says how many were left out. Leaving a commit out is final: a later start
  without the flag does not bring it back. It is off by default, and better so for a long run: leaving out
  test and dependency commits makes later cherry-picks conflict more often. A demo that uses it says so.
  `--plan` does not go with it, as the plan already shows the files in scope of each commit.
- `--interval` takes `s`, `m` or `h` and defaults to `20m`. Failed fetches and pushes of `main` are
  retried for about five minutes.
- On GitHub, pushing a commit that changes a workflow file needs a token with the `workflow` scope.

## Limits

| | Supported | Not yet |
|---|---|---|
| Languages | TypeScript, JavaScript, Python 3.10+ | everything else |
| Test runners | Vitest, Jest, Mocha 10 and 11, `node --test`, pytest, unittest (through pytest) | Mocha 12 and older than 10; `node --test` with `--import`, `--require` or a loader; unittest suites that rely on `load_tests` or on a runner of their own, such as Django's `manage.py test` |
| Repositories | one package, on GitHub, tests under about 3 minutes | monorepos, GitLab, Bitbucket |
| Environments | Linux, macOS, Windows through WSL2 | native Windows |

- The free plan of SonarQube Cloud analyses only `main` and pull requests that target it.
- SonarQube's word on a merged fix is asked for on the night of the merge and the night after, on each until
  the answer is `closed`. An answer of `open` on the night of the merge counts as waiting, since SonarQube may
  need longer than the 10 minutes that the report waits for its analysis of the merge; an
  issue that SonarQube no longer returns, or that a person marked as accepted or a false positive, stays
  waiting. Security hotspots are read for `main` only: `api/hotspots/search` on SonarQube Cloud has no branch or
  pull request parameter.
- Lines that a later commit replaced are not audited.
- Some mutants cannot be killed, because they do not change what the code does. They cost up to
  `maxAttemptsPerMutant` attempts and are reported as not killed.
- With Vitest and Jest, StrykerJS runs only the tests that import a changed file, directly or through other files; if there are none,
  it runs all of them. Tests that reach the code only through a child process or a lazy import can be missed,
  so a mutant that they would kill can be reported as not killed.
- With Mocha, StrykerJS runs all tests for every mutant: Mocha cannot pick the tests that import a file. The
  workflow from `nightaudit init` runs Mocha without coverage; set up coverage for SonarQube by hand, such as
  with c8 writing `coverage/lcov.info`.
- With `node --test`, StrykerJS runs every test file for every mutant, one file at a time, so large suites
  are slow. A kill is known per file only: the report names the test file, not the test. Test files are the
  test paths that import `node:test`.
- mutmut skips module-level code, nested classes and most decorated functions.
- Property tests run only in Night Audit's own checkouts, where it installs fast-check or Hypothesis. Tests
  that hold are thrown away; a suspected bug's pull request cannot run in CI without the library. A commit
  whose new tests already found a suspected bug gets no property tests.
- "Agent-written" in the report comes from the commit's author and co-author lines, and from the line
  `Implemented by Tirion (headless)` that `autobuild.sh` writes into its commits. An agent that leaves none
  of these traces counts as a person.
- A lost connection to the model provider is waited out, first by Tirion and Night Audit, then by the waits
  of the step (1, 5 and 15 minutes); only a longer outage parks the commit. A commit parked for a machine
  reason the same night is put back into the queue once at the next start of `run`, so it needs no person
  within the same night. Not one with a suspected bug, one the model provider refused, or one parked by a
  guardrail; a machine-parked commit of an earlier night is not retried by itself either.
- Other parked commits are not audited again by themselves. `nightaudit retry` puts one back in the queue, but
  not while a run is alive, and not when it has a suspected bug: a person must judge that. It starts at the stage that
  was parked, or at the Fixer when the Fixer had parked one of the commit's fixes; finished stages and fixes are kept, and no pull request is opened or merged twice. If nothing
  has changed, it is parked again. When the retry starts at the Fixer and the Fixer makes a fix again, its new
  head replaces the old one on the same `nightaudit/*` branch (`--force-with-lease` on the head the branch had),
  the pull request gets a comment `Night Audit retried this fix: new head abc1234.`, and the Gatekeeper judges
  the new head. A repair of the old head counts as the commit's one repair.
- Commits that were parked by a version without causes are not found by `--machine`; give their SHA.
- On a protected `main` the report and the run log cannot be committed; Slack and the exit code then say so. Set
  `report.branch` to a branch without protection, such as `night-audit-reports`: Night Audit creates it, and the
  links go there.
- `agents.maxCallsPerCommit` is counted in memory: after a kill or restart the count starts again, so one
  commit can use more calls over several processes.
- `agents.remember` knows a mutant by its file, mutator, replacement and the original line with 5 lines around
  it, so a change near the line makes it new and it is tried again. When something stops the
  Fixer's work on a commit's mutants early, such as a used-up budget, nothing is remembered for that commit. A damaged `.nightaudit/memory.json` is not overwritten: the memory is off for that run and every
  survivor is tried.
- A Tirion session can be resumed only in the folder where it started. After a lost worktree the Fixer starts
  a fresh session (seen in the first rehearsal, [ACCEPTANCE.md](ACCEPTANCE.md)).
- `requiredChecks` names are compared exactly, case included, with the job's name, not the workflow's.
- The GitHub Action runs only the demo. The nightly audit needs a machine of your own: a Claude plan cannot
  sign in on a hosted runner, and a job ends after 6 hours.
- One run on a real repository has fixed SonarQube issues: on Dec 22, on the pathe fork,
  [pathe#13](https://github.com/Ishaan2053/pathe/pull/13) fixed two, was merged, and SonarQube closed both
  ([recorded](ACCEPTANCE.md#sonarqube-scene-on-pathe-a-fixed-issue-and-a-kill--9)). That was a two-hour run, not the
  [official one](ACCEPTANCE.md#official-run-t20), which lasted 8 hours and met no SonarQube issue.
- No run on a real repository has found a real suspected bug. The one reported, in
  [pathe#14](https://github.com/Ishaan2053/pathe/pull/14), was a false alarm: two of upstream's own tests ran into
  their time limit. A failing test in a file that the new tests did not touch is no longer reported as one; a new
  test that times out twice on a slow machine still is.
- The Python adapter has been run on the sample project with real tools (pytest, mutmut), with GitHub and SonarQube
  as fakes ([recorded](ACCEPTANCE.md#b-py-sample)). No audit has been run on a real Python repository yet: the
  humanize fork is set up but was not audited. Only mutmut was tried on humanize's code, while the adapter was built
  ([DECISIONS.md](DECISIONS.md#t10-python-adapter)).
- The pull-the-plug drill has not been run with `--repo`. Runs on the ufo and pathe forks were killed with `kill -9`
  and continued ([ACCEPTANCE.md](ACCEPTANCE.md)).
- No font, no card: the picture needs a system font such as DejaVu Sans (`fonts-dejavu-core` on Debian and
  Ubuntu). Without one, `nightaudit report` prints `no font found, so no card was made`, writes the other files
  and exits with 0. The same holds when the picture cannot be drawn for another reason, and for a run, which
  then commits and posts the report without it.
- The card adds about 60 KB per night to the repository's history, since each report commit has its PNG.
  `report.image: false` stops that.
- The card in Slack needs a public repository: Slack fetches it without a login. A report committed again later
  the same night gets a new PNG commit, but the message, posted once, keeps the first one.

## Auditing this repository

Night Audit can audit its own code. Use a second clone, with its own `.nightaudit/`, and start the CLI from
that clone:

```sh
git clone https://github.com/Ishaan2053/night-audit.git night-audit-self
cd night-audit-self
pnpm install --frozen-lockfile --registry=https://registry.npmjs.org/
node src/cli/index.ts run --hours 7                  # starts with the newest commit of main
node src/cli/index.ts run --hours 7 --since <sha>    # or: every commit after this one
```

- `<sha>` is the last commit **before** the work to audit.
- **Not in the clone where `autobuild.sh` works:** a run writes reports into its checkout. They would block
  `autobuild.sh` or end up in the pull request of a ticket.
- **Never while `autobuild.sh` works**, not even in the second clone: both load the machine, and tests then
  run into their timeouts.
- The secrets are the same as in the [Quick start](../README.md#quick-start). The budgets in `nightaudit.yml` are set for
  this repository: more minutes and fewer mutants per commit, because its tests are slow.

## Development

```sh
pnpm check                          # lint, typecheck, tests with coverage; needs no account
```

Tests with real services run only with `NIGHTAUDIT_LIVE=1`. See [ACCEPTANCE.md](ACCEPTANCE.md)
before you set it: one of them pushes to a fork.

