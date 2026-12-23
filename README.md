# Night Audit

**Your agents ship all day. This checks their work all night.**

[![CI](https://github.com/Ishaan2053/night-audit/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/Ishaan2053/night-audit/actions/workflows/ci.yml)
[![Drills](https://github.com/Ishaan2053/night-audit/actions/workflows/drills.yml/badge.svg?branch=main)](https://github.com/Ishaan2053/night-audit/actions/workflows/drills.yml)
[![Quality gate](https://sonarcloud.io/api/project_badges/measure?project=Ishaan2053_night-audit&metric=alert_status)](https://sonarcloud.io/project/overview?id=Ishaan2053_night-audit)
[![Coverage](https://sonarcloud.io/api/project_badges/measure?project=Ishaan2053_night-audit&metric=coverage)](https://sonarcloud.io/project/overview?id=Ishaan2053_night-audit)
[![Release](https://img.shields.io/github/v/release/Ishaan2053/night-audit)](https://github.com/Ishaan2053/night-audit/releases)
[![Licence: MIT](https://img.shields.io/badge/licence-MIT-blue)](LICENSE)

Night Audit is a CLI that audits each commit merged to `main` overnight, with SonarQube and mutation testing.
Tirion writes the missing tests and fixes, and only what passes CI and the SonarQube quality gate merges.

**Watch the video (3 min):** https://youtu.be/s9qFLoJVBQs

**Try it** in about a minute, with no account and no config:

```sh
npx github:Ishaan2053/night-audit demo
```

Git, the Omega workflow, the ledger, StrykerJS and the sample's tests are real; Tirion's answers, GitHub and
SonarQube are canned ([the demo](docs/GUIDE.md#the-demo)).

## The official run

[![The card of the official run on Ishaan2053/ufo: nothing needs you; the tests caught 80% of mutants before the night and 99% after; 54 commits audited, 5 test pull requests merged.](reports/2026-12-20.png)](reports/2026-12-20.md)

8 hours on a fork of [unjs/ufo](https://github.com/unjs/ufo), the night of 2026-12-20:

- **It ran all night:** 54 commits audited in 8 h 0 min, with 0 restarts ([run log](runs/runlog-2026-12-20.md)).
- **It merged real tests:** [5 pull requests](https://github.com/Ishaan2053/ufo/pulls?q=is%3Apr+is%3Amerged) written by
  Tirion, killing 14 surviving mutants.
- **SonarQube had the last word:** each merged only after CI and a passed quality gate
  ([project](https://sonarcloud.io/project/overview?id=ishaan2053_ufo)).

The fork's commits are replayed upstream history, not new work ([disclosure](#replay-mode-disclosure)).
More proof: [acceptance results](docs/ACCEPTANCE.md) · [how each ticket was built](docs/EVIDENCE.md).

## Six stages, four agents

Each night is a checkpointed Omega workflow, with one step per commit and stage.

```mermaid
flowchart TB
  main[("Commits merged to main")] --> intake
  subgraph night["Omega workflow, for each commit"]
    direction TB
    intake["<b>Intake</b><br/>finds the commit's lines"] --> analyst["<b>Analyst</b><br/>collects issues on those lines"]
    analyst --> mutator["<b>Mutator</b><br/>breaks those lines: do tests notice?"]
    mutator --> fixer["<b>Fixer</b><br/>gets tests and fixes written, checks the diff"]
    fixer --> gate["<b>Gatekeeper</b><br/>opens the PR, waits, applies the policy"]
  end
  sonar{"SonarQube"} -- issues --> analyst
  stryker{"StrykerJS or mutmut"} -- surviving mutants --> mutator
  tirion{"Tirion"} -- tests and fixes --> fixer
  checks{"GitHub CI and SonarQube quality gate"} -- pass or fail --> gate
  gate -- "red: one repair" --> tirion
  gate -- "green, policy allows" --> merged(["Merged"])
  gate -- "anything else" --> waits(["Waits for you, with a reason"])
  merged --> reporter["<b>Reporter</b><br/>morning report"]
  waits --> reporter
```

**Agents advise, fixed code decides.** Four Omega agents may ask a model for advice. They are off unless
`agents.model: claude-plan`, and when a model fails, the fixed rules go on alone.

| Agent | May decide | May not decide |
|---|---|---|
| Analyst brief (`analyst`) | The order of the issues and an approach | Which issues are fixed |
| Mutant triage (`triage`) | The order of the surviving mutants, which are likely equivalent | To hide or drop a survivor |
| Reviewer (`reviewer`) | To object to a finished fix and send it back to Tirion once | To block or allow a merge |
| Repair brief (`repair-brief`) | The likely cause of a red check and up to five steps | Whether a repair happens |

None of them can change which lines may be edited or what merges.
More: [Six stages, four agents in detail](docs/GUIDE.md#six-stages-four-agents-in-detail).

### Pull the plug

A killed run continues where it stopped and repeats nothing. The ledger notes each external effect before and
after it happens, and looks up whatever was cut off in between:

```mermaid
sequenceDiagram
  participant N as Night Audit
  participant L as Ledger on disk
  participant G as GitHub
  N->>L: opening the pull request: started
  N->>G: open the pull request
  Note over N: kill -9
  N->>L: restart: what is unfinished?
  L-->>N: the pull request, no result yet
  N->>G: does it exist already?
  G-->>N: yes
  N->>L: done, no second pull request
```

[The drill](docs/GUIDE.md#the-pull-the-plug-drill) does this with a real `SIGKILL`, and CI runs it on Linux and
macOS: `npx github:Ishaan2053/night-audit drill`.

## Install

You need Linux or macOS ([Windows: WSL2](docs/GUIDE.md#windows-wsl2)), Node.js 22.18 or newer, pnpm, git,
[`gh`](https://cli.github.com) and `tirion`, both signed in, and a SonarQube Cloud project with automatic analysis
switched off. Python repositories, and the tests of this one, also need `python3` 3.10 or newer with `venv`.

```sh
git clone https://github.com/Ishaan2053/night-audit.git
cd night-audit
pnpm install --registry=https://registry.npmjs.org/
alias nightaudit="node $PWD/src/cli/index.ts"
```

There is no build step. Other ways, npx and the release package: [Commands](docs/GUIDE.md#commands).

## Quick start

1. In the repository to audit, run `nightaudit init`. It writes `nightaudit.yml`, `sonar-project.properties` and a
   CI workflow, and never changes existing files. Check the SonarQube organization and project key: upper and
   lower case matter.
2. Add `SONAR_TOKEN` as a GitHub Actions secret, add `.nightaudit/` to `.gitignore`, then commit and push to `main`.
3. Set the secrets in your environment; they are read from nowhere else:

   | Variable | Needed for |
   |---|---|
   | `SONAR_TOKEN` | reading issues and the quality gate |
   | `GITHUB_TOKEN` | `gh`, unless it is signed in another way |
   | `NIGHTAUDIT_SLACK_WEBHOOK` | the Slack message; optional |
   | `FI_API_KEY` and `FI_SECRET_KEY` | sending Omega traces to Future AGI; optional, off without both |

4. Check everything with `nightaudit doctor`.
5. Start it with `nightaudit run --hours 7`. The first run audits only the newest commit; `--since <sha>` audits
   every commit after that one. After a kill, run the same command again.

| Command | What it does |
|---|---|
| `nightaudit init` | writes the config and a CI workflow |
| `nightaudit demo` | audits a small sample repository; needs no accounts |
| `nightaudit doctor` | checks the machine, the secrets, GitHub, SonarQube and Tirion |
| `nightaudit run` | audits the queue |
| `nightaudit status` | shows the run, the queue and what was parked |
| `nightaudit retry` | puts a parked commit back in the queue |
| `nightaudit report` | writes the report files again |
| `nightaudit schedule` | starts a run [every night](docs/GUIDE.md#every-night) |
| `nightaudit drill` | kills a run and checks that nothing is lost or repeated |
| `nightaudit replay` | feeds upstream commits to a demo fork |
| `nightaudit workflow` | prints the Omega workflow as Mermaid |

In the guide: [every option](docs/GUIDE.md#commands) · [configuration](docs/GUIDE.md#configuration) ·
[running a night](docs/GUIDE.md#running-a-night) · [limits](docs/GUIDE.md#limits) ·
[development](docs/GUIDE.md#development).

## Merge policies and guardrails

| `merge` | What merges by itself |
|---|---|
| `tests-only` | pull requests that change nothing but tests |
| `none` | nothing; every pull request waits for you |
| `all` | fixes to the sources too |

Every policy needs green CI **and** a passed SonarQube quality gate. These rules are code, not prompts:

- One changed path outside the tests, and a `tests-only` pull request waits for you.
- New tests are kept only if they kill a mutant. **Existing tests are append-only**: a changed or removed line, or
  a new `.skip`, `.only` or mock, parks the commit.
- A new test that fails on the current code is a **suspected bug**: its pull request is never merged by itself.
- A SonarQube fix may change only lines of the audited commit.
- Tirion never gets the GitHub, SonarQube or Slack secrets.

With every policy, Night Audit pushes its report and run log straight to `main`; if yours is protected, set
`report.branch`. Every rule:
[Merge policies and guardrails in detail](docs/GUIDE.md#merge-policies-and-guardrails-in-detail).

## What you get in the morning

- **A report** in `reports/`, committed to `main` as Markdown, HTML and the card above. It opens with one sentence
  that says what you must do, then lists what needs you, what merged, what went wrong and the evidence for each fix.
  See [the official run's](reports/2026-12-20.md).
- **A run log** with every step, restart and gap. See [the official run's](runs/runlog-2026-12-20.md).
- **One Slack message**, if a webhook is set.

Do this once in the audited clone, or `git pull` stops at the HTML page and the run log:

```sh
echo 'reports/' >> .git/info/exclude      # your report.markdownDir
```

More: [What you get in the morning in detail](docs/GUIDE.md#what-you-get-in-the-morning-in-detail).

## Replay mode disclosure

For demos, `nightaudit replay` gives a fork a steady flow of "daily merges": it cherry-picks the next upstream commit
onto the fork's `main`, once per interval.

**Replayed commits are real upstream history, not new work.** The code, message and author are those of the upstream
commit. Only the timing and the commit SHA are ours, and each message ends with
`(cherry picked from commit <upstream sha>)`. Any demo that uses replay says so.

The forks are of `unjs/ufo`, `python-humanize/humanize` and `unjs/pathe` ([docs/FORKS.md](docs/FORKS.md)). Options:
[Replay mode in detail](docs/GUIDE.md#replay-mode-in-detail).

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
  changes to `autobuild.sh` (one line, and the setting for Tirion's model) and added `.gitattributes`. On Dec 23, 2026, after the
  build, it rewrote this README with its diagrams, and wrote `CHANGELOG.md` and the workflows `drills.yml` and
  `release.yml`.

## Licence

[MIT](LICENSE)
