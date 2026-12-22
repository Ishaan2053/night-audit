# Night Audit

**Your agents ship all day. This checks their work all night.**

Night Audit is a CLI that audits each commit merged to `main` overnight, with SonarQube and mutation testing,
lets Tirion write the missing tests and fixes, and merges only what passes CI and the SonarQube quality gate.

[![The card of the official run on Ishaan2053/ufo: nothing needs you; the tests caught 80% of mutants before the night and 99% after; 54 commits audited, 5 test pull requests merged.](reports/2026-12-20.png)](reports/2026-12-20.md)

**The official run**, 8 hours on a fork of [unjs/ufo](https://github.com/unjs/ufo), night of 2026-12-20
([recorded in ACCEPTANCE.md](docs/ACCEPTANCE.md#official-run-t20)):

- **It ran all night:** [the run log](reports/runlog-2026-12-20.md) shows 8 h 0 min, 0 restarts and 0 gaps
  longer than 3 minutes, for 54 commits audited.
- **It merged real tests:** [5 merged test pull requests on the ufo fork](https://github.com/Ishaan2053/ufo/pulls?q=is%3Apr+is%3Amerged),
  written by Tirion, killing 14 surviving mutants.
- **SonarQube had the last word:** each merged only after CI and a passed quality gate of the
  [SonarQube project](https://sonarcloud.io/project/overview?id=ishaan2053_ufo).

The fork's commits are replayed upstream history, not new work ([Replay mode disclosure](#replay-mode-disclosure)).
Built for the WeMakeDevs Night Shift hackathon.

**Try it** with no account and no config:

```sh
npx github:Ishaan2053/night-audit demo
```

Git, the Omega workflow, the ledger, StrykerJS and the sample's tests are real; Tirion's answers, GitHub and
SonarQube are canned. More in [the demo](docs/GUIDE.md#the-demo).

**Contents:** [Six stages, four agents](#six-stages-four-agents) · [Install](#install) ·
[Quick start](#quick-start) · [Merge policies and guardrails](#merge-policies-and-guardrails) ·
[What you get in the morning](#what-you-get-in-the-morning) · [Replay mode disclosure](#replay-mode-disclosure) ·
[AI tools used](#ai-tools-used) · [Guide](docs/GUIDE.md)

**Reference in [docs/GUIDE.md](docs/GUIDE.md):** [What it does](docs/GUIDE.md#what-it-does) ·
[Doctor](docs/GUIDE.md#doctor) · [Every night](docs/GUIDE.md#every-night) ·
[Configuration](docs/GUIDE.md#configuration) · [Traces](docs/GUIDE.md#traces) ·
[Evaluating the agents](docs/GUIDE.md#evaluating-the-agents) · [The pull-the-plug drill](docs/GUIDE.md#the-pull-the-plug-drill) ·
[Windows (WSL2)](docs/GUIDE.md#windows-wsl2) · [Limits](docs/GUIDE.md#limits) ·
[Auditing this repository](docs/GUIDE.md#auditing-this-repository) · [Development](docs/GUIDE.md#development)

**More evidence:** [SonarQube projects](https://sonarcloud.io/organizations/ishaan2053/projects) ·
[Acceptance results](docs/ACCEPTANCE.md) · [Demo forks](docs/FORKS.md) · [Decisions](docs/DECISIONS.md) ·
[Build log](docs/BUILD_LOG.md) · [Evidence](docs/EVIDENCE.md) · an earlier
[two-hour rehearsal report](https://github.com/Ishaan2053/ufo/blob/main/reports/2026-12-17.md)
([recorded](docs/ACCEPTANCE.md#two-hours-on-ufo): 31 commits audited, 18 mutants, 1 survivor, 16 model calls).

## Six stages, four agents

Each night is a checkpointed Omega workflow with one step per commit and stage. Six stages:

| Stage | Job | Works with |
|---|---|---|
| Intake | Lists the commits on `main` since the last audited one and finds their lines in the current `main` | git |
| Analyst | Collects the SonarQube issues on those lines | SonarQube |
| Mutator | Runs the tests twice to find unstable ones, then mutates the changed lines | StrykerJS or mutmut |
| Fixer | Writes tests and fixes on a branch of its own; code then checks what it changed | Tirion, started through Omega |
| Gatekeeper | Opens the pull request, waits for CI and the quality gate, applies the merge policy | GitHub, SonarQube |
| Reporter | Sums up each batch; at the end of the run the morning report is published | git, Slack |

Four Omega agents ask a model for advice, and only those four. They are off unless `agents.model: claude-plan`:

| Agent | May decide | May not decide | File |
|---|---|---|---|
| Analyst brief (`analyst`) | The order of the issues, why each matters and an approach | Which issues are fixed, which lines may change | `src/agents/analyst-brief.ts` |
| Mutant triage (`triage`) | The order of the surviving mutants, what each may break, which are likely equivalent | To hide or drop a survivor, which lines may change | `src/agents/triage.ts` |
| Reviewer (`reviewer`) | Approve, object or be unsure about a finished fix; with an objection, send it back to Tirion once | To block or allow a merge, to relax a rule | `src/review/reviewer.ts` |
| Repair brief (`repair-brief`) | After red CI or a failed gate: the likely cause and up to five steps | Whether a repair happens, which lines may change, what merges | `src/agents/repair-brief.ts` |

The decisions that matter are fixed code: which lines may change and what merges. The same commit, tests and
quality gate give the same merge, whatever a model says. When a model fails, the fixed rules decide. The
ledger (`.nightaudit/ledger.jsonl`) gives each external effect a key, so a killed run repeats none.
Details, the Omega guardrail and what each tool does: [Six stages, four agents in detail](docs/GUIDE.md#six-stages-four-agents-in-detail).

## Install

You need Linux or macOS (Windows: see [WSL2](docs/GUIDE.md#windows-wsl2)) and:

- Node.js 22.18 or newer, pnpm and git
- [`gh`](https://cli.github.com) and `tirion`, both signed in
- a SonarQube Cloud project for the repository, with automatic analysis switched off
- for Python repositories, and for the tests of this one: `python3` 3.10 or newer (on Debian and Ubuntu
  with `python3-venv`)

To try it without a clone, run any command through npx. npm fetches the repository from GitHub and builds
it once into its cache (nothing is published to the npm registry):

```sh
npx github:Ishaan2053/night-audit --help
npx github:Ishaan2053/night-audit drill
```

`schedule install` refuses to run from the npx cache, which npm can delete; use a clone for that. A clone
needs no build step: it runs the TypeScript in `src/` directly.

```sh
git clone https://github.com/Ishaan2053/night-audit.git
cd night-audit
pnpm install --registry=https://registry.npmjs.org/
node src/cli/index.ts --help        # there is no build step
```

Omega comes with the dependencies. The examples below use this alias, set in the same directory:

```sh
alias nightaudit="node $PWD/src/cli/index.ts"
```

## Quick start

1. In the root of the repository to audit, run `nightaudit init`. It detects the language and test runner and
   writes `nightaudit.yml`, `sonar-project.properties` and a CI workflow that runs the tests with coverage and
   the SonarQube scan. Existing files are never changed. Check the SonarQube organization and project key:
   upper and lower case matter. All keys: [Configuration](docs/GUIDE.md#configuration).
2. Add `SONAR_TOKEN` as a GitHub Actions secret, then commit and push the files to `main`. CI must run
   the scan on `main` and on pull requests.
3. Set the secrets. They are read from the environment only:

   | Variable | Needed for |
   |---|---|
   | `SONAR_TOKEN` | reading issues and the quality gate |
   | `GITHUB_TOKEN` | `gh`, unless it is signed in another way |
   | `NIGHTAUDIT_SLACK_WEBHOOK` | the Slack message; optional |
   | `FI_API_KEY` and `FI_SECRET_KEY` | sending Omega traces to Future AGI; optional |

   Without both `FI_` keys, no trace is sent anywhere.
4. Check the machine and the repository with `nightaudit doctor` ([Doctor](docs/GUIDE.md#doctor)).
5. Run it: `nightaudit run`, or `nightaudit run --hours 7` to look for new commits every five minutes until
   the time is up. The first run audits only the newest commit of `main`; `--since <sha>` audits every commit
   after that one. Add `.nightaudit/` to `.gitignore`. After a kill, start it again: it continues at the step
   that was interrupted. More in [Running a night](docs/GUIDE.md#running-a-night); to start it every night,
   see [Every night](docs/GUIDE.md#every-night).

| Command | What it does |
|---|---|
| `nightaudit init` | writes the config, the SonarQube properties and a CI workflow |
| `nightaudit demo [--dir <dir>] [--open]` | audits a small sample repository; needs no accounts. See [the demo](docs/GUIDE.md#the-demo) |
| `nightaudit run [--hours N] [--since <sha>] [--fresh]` | audits the queue; `--since` adds every commit of `main` after the given one; after a kill, the same `--hours` keep the planned end, unless `--fresh` is given |
| `nightaudit doctor [--probe] [--hours N]` | checks the config, secrets, Node, git, gh, Tirion, the language's tool, disk, memory, the ledger and whether a run is alive, then reads GitHub and SonarQube, asks Tirion about its provider and, on a demo fork, counts the commits left to replay; exit 1 on a failure, 2 on a wrong option. See [Doctor](docs/GUIDE.md#doctor) |
| `nightaudit status` | shows whether a run is alive, its last heartbeat, the step in progress, the queue and what was parked |
| `nightaudit retry <sha>` | puts a parked commit back in the queue; the next `run` audits it. At least 7 characters of the SHA |
| `nightaudit retry --machine` | the same for every commit that was parked because the machine or a service failed |
| `nightaudit report [--date YYYY-MM-DD]` | writes the report files again; publishes nothing |
| `nightaudit replay` | feeds upstream commits to a fork, see [Replay mode disclosure](#replay-mode-disclosure) |
| `nightaudit replay --plan` | shows which upstream commits are left and which will be skipped; changes nothing |
| `nightaudit drill [--repo <dir>]` | runs the [pull-the-plug drill](docs/GUIDE.md#the-pull-the-plug-drill) |
| `nightaudit drill --hostile` | shows that the guardrails hold when Tirion cheats |
| `nightaudit schedule install --at 23:00 --hours 7` | starts a run every night, see [Every night](docs/GUIDE.md#every-night) |
| `nightaudit schedule status` | shows the schedule, the last night and whether cron runs |
| `nightaudit schedule remove` | removes the schedule |
| `nightaudit schedule tick` | what cron calls every 15 minutes; starts or continues the night when it is due |
| `nightaudit workflow --diagram [--commits N]` | prints the Omega workflow of a batch as Mermaid |

## Merge policies and guardrails

| `merge` | What merges by itself |
|---|---|
| `tests-only` | pull requests that change nothing but tests |
| `none` | nothing; every pull request waits for you |
| `all` | fixes to the sources too |

Every policy needs green CI **and** a passed SonarQube quality gate. These rules are code, not prompts:

- At least one check must really run and pass; with `requiredChecks`, only checks of those job names count.
- Under `tests-only`, the paths in the git diff decide: one path outside the tests, and the pull request waits.
- A new test that fails on the current code goes into a pull request that is never merged: a **suspected bug**.
- New tests are kept only if they kill a mutant. **Existing tests are append-only**: a changed, moved or removed
  line, or a new `.skip`, `.only` or mock, parks the commit without a pull request.
- A SonarQube fix may change only lines of the audited commit.
- The reviewer's verdict is shown, but no policy reads it. A red pull request gets one repair by Tirion
  (`repair: false` turns it off).
- Tirion does not get the GitHub, SonarQube or Slack secrets. Nobody is asked anything during a run: what is
  refused or uncertain is parked with a reason.

With every policy, also `none`, Night Audit pushes its report and its run log straight to `main`; if yours is
protected, set `report.branch` to a branch of their own, which Night Audit creates. Every rule, the waits for plan limits and the retries: [Merge policies and guardrails in detail](docs/GUIDE.md#merge-policies-and-guardrails-in-detail).

## What you get in the morning

- `reports/YYYY-MM-DD.md`, committed to `main`. It opens with one sentence, written by fixed code, that says
  what you must do, such as `Nothing needs you. 54 commits audited, 5 test pull requests merged, 14 test gaps closed.`
  **Needs you** lists suspected bugs, pull requests waiting and parked commits; **Merged** says what each merge
  protects now; **What went wrong** names a kill, mutants that Tirion could not kill and data that could not be
  read; **Evidence** shows one chain per fix, from the finding to the merge. See [reports/2026-12-20.md](reports/2026-12-20.md).
- `reports/YYYY-MM-DD.html`, one file that loads nothing, and `reports/YYYY-MM-DD.png`, the card above.
- One Slack message per night, if a webhook is set.
- `reports/runlog-YYYY-MM-DD.md`: every step with its times, restarts and every gap of more than three minutes
  without a heartbeat. See [reports/runlog-2026-12-20.md](reports/runlog-2026-12-20.md).

**Do this once in the audited clone**, or `git pull` stops at the HTML page and the run log:

```sh
echo 'reports/' >> .git/info/exclude      # your report.markdownDir
```

Every section of the report, the trend, the card and Slack:
[What you get in the morning in detail](docs/GUIDE.md#what-you-get-in-the-morning-in-detail).

## Replay mode disclosure

`nightaudit replay` gives a fork a steady flow of "daily merges" for demos. It takes the next commit from the
upstream project, cherry-picks it onto the fork's `main` and pushes it, once per interval.

**Replayed commits are real upstream history, not new work.** The code, message and author are those of
the upstream commit. Only the timing and the commit SHA are ours, and each message ends with
`(cherry picked from commit <upstream sha>)`, so every commit can be traced. Any demo that uses replay
says so.

The demo uses three forks ([docs/FORKS.md](docs/FORKS.md)): `unjs/ufo`, `python-humanize/humanize` and
`unjs/pathe`. The options `--upstream`, `--from`, `--count`, `--interval`, `--once`, `--plan` and
`--skip-unscoped`: [Replay mode in detail](docs/GUIDE.md#replay-mode-in-detail).

## AI tools used

- **Tirion** is the build tool: `autobuild.sh` runs it headless, one ticket of `TICKETS.md` at a time.
  [docs/BUILD_LOG.md](docs/BUILD_LOG.md) has the session of each ticket. [docs/EVIDENCE.md](docs/EVIDENCE.md), made
  from GitHub's own data by `pnpm evidence`, shows each ticket's pull request with its CI and SonarQube checks, and
  the commits the quality gate stopped and Tirion repaired. At night, Tirion also does the repairs.
- **Omega** is the agent runtime inside the product. It is not used to write code for this repository.
- **Claude**: the product itself can call it at run time through Omega, with the `claude` command on your
  Claude plan, when `agents.model` is `claude-plan` (`src/agents/claude-model.ts`). Then the four agents ask it
  for advice. This is off by default. `pnpm eval:agents` also calls it, to score the triage and the reviewer
  (see [Evaluating the agents](docs/GUIDE.md#evaluating-the-agents)). `claude` gets no tools of its own, no API
  key and an empty directory instead of the repository; the Analyst's SonarQube tools are run by Omega in code.
- `OPERATOR.md` is a runbook for an AI assistant, such as Claude Code, that watches `autobuild.sh` and
  restarts it. It forbids the assistant to write code, tests or docs.
- **Claude Code** planned the second and later phases (`TICKETS.md` from T21, `docs/ROADMAP.md`) and operated
  the build, the rehearsals and the official run, with its own scripts under `.autobuild/` (not in the repository).
  It wrote the operator's records: the results in `docs/ACCEPTANCE.md`, `docs/FORKS.md`, `docs/DEMO.md`,
  `docs/SUBMISSION.md`, and the reports copied into `reports/`. It wrote no product code or tests. It made two small
  changes to `autobuild.sh` (one line, and the setting for Tirion's model) and added `.gitattributes`.

## Licence

[MIT](LICENSE)
