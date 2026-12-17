# Night Audit

**Your agents ship all day. This checks their work all night.**

> Status: in development. All commands listed by `nightaudit --help` work; a nightly schedule does
> not exist yet.

## What it does

Night Audit is a CLI you run in a repository with one config file. Each night it
will take the commits merged to `main` since the last run and audit each one with
checks that are too slow for a pull request: SonarQube new-code issues, and
mutation testing on the changed lines. It repairs what fails, merges nothing
unless the SonarQube quality gate passes, and leaves a report for the morning.

## Agents

The pipeline is a checkpointed Omega workflow with one step per commit and stage:

| Agent | Job |
|---|---|
| Intake | Lists the commits on `main` since the last audited one |
| Analyst | Collects SonarQube new-code issues for the commit |
| Mutator | Runs mutation testing on the changed lines |
| Fixer | Runs Tirion headless to write tests and fixes on a branch |
| Gatekeeper | Opens the pull request, waits for CI and the quality gate, applies the merge policy |
| Reporter | Sums up each batch; at the end of the run, the morning report is published |

## How to run

Needs Node.js 22.18 or newer and pnpm, on Linux or macOS. Python repositories, and the tests
of this one, also need `python3` 3.10 or newer (on Debian and Ubuntu with `python3-venv`).

```sh
pnpm install
pnpm check                          # lint, typecheck, tests with coverage
node src/cli/index.ts --help        # the nightaudit CLI; there is no build step
```

To set up a repository, run `init` from its root:

```sh
node /path/to/night-audit/src/cli/index.ts init
```

It detects the language and test runner (Vitest, Jest or pytest) and writes
`nightaudit.yml`, `sonar-project.properties` and a CI workflow that runs the tests
with coverage and the SonarQube scan. Existing files are never changed.

Secrets are read from the environment only: `GITHUB_TOKEN`, `SONAR_TOKEN` and the
variable named by `report.slackWebhookEnv`.

Then audit what was merged:

```sh
node /path/to/night-audit/src/cli/index.ts run
```

- It needs `gh` and `tirion`, both signed in, `SONAR_TOKEN`, and a CI workflow that runs the
  SonarQube scan on `main` and on pull requests.
- The first run audits only the newest commit of `main`. Later runs continue from there.
- It ends when no commit is left. With `--hours 7` it looks for new commits every five minutes
  until the time is up, then finishes the commit in progress and publishes the report. Commits that
  it did not begin stay in the queue for the next run.
- A lost connection does not end a run with `--hours`. After a kill, start it again: it continues at the step that was
  interrupted and does not repeat a pull request or a merge. A second start while it runs ends
  right away with exit code 0.
- It works in `.nightaudit/`, not in your checkout. New tests and SonarQube fixes get a pull
  request each. What it cannot finish is parked, with the reason in `.nightaudit/ledger.jsonl`.

### Is it still running?

```sh
node /path/to/night-audit/src/cli/index.ts status
```

This shows whether a run is alive, its last heartbeat, the step in progress, the queue and what was
parked. It also works during a run.

A run leaves two logs per night in your checkout, neither of them committed:

- `.nightaudit/run-YYYY-MM-DD.log` has one JSON line per minute, and one for each start and end.
- `reports/runlog-YYYY-MM-DD.md` is the same for people: start and end, every step with its times,
  and restarts. A time without a heartbeat for more than three minutes is listed as a **gap**,
  whether the process was dead or the computer slept.

### The pull-the-plug drill

```sh
scripts/pull-the-plug.sh                  # same as: nightaudit drill
scripts/pull-the-plug.sh --repo <dir>     # on a real repository
```

The drill starts a run, kills it with `kill -9` while the Fixer works, starts it again, and checks
in the ledger and on GitHub that no finished step ran twice and no pull request exists twice. It
prints a PASS/FAIL table and ends with exit code 1 on a FAIL. The step that was killed does start
again: that is how the work continues.

Without `--repo` it uses a temporary repository and needs no accounts: git, Omega, the ledger and
the kill are real; GitHub, SonarQube, Tirion and the test tools are fakes. With `--repo` everything
is real, including the pull requests and merges, and the repository must have a commit that the Fixer
works on.

### The morning report

At the end of a run, Night Audit publishes the report of the night, built from its ledger alone:

- `reports/YYYY-MM-DD.md` is committed straight to `main` on GitHub, so Night Audit must be allowed
  to push there. Your checkout is not changed. These commits are not audited.
- A Slack message, once per night, when the variable named by `report.slackWebhookEnv` is set.
- `reports/YYYY-MM-DD.html` is written to your checkout and not committed. It is one file that loads
  nothing; its first 1200x630 pixels are a card for a screenshot. `report.html: false` turns it off.

A night lasts from noon to noon in local time and has the date on which it starts. Known secrets and
text that looks like a token are removed. When something could not be published, `run` says so and
ends with exit code 1.

```sh
node /path/to/night-audit/src/cli/index.ts report --date 2026-12-18
```

This writes both files into your checkout again and publishes nothing. Without `--date`, it takes the
last night in which a commit was finished.

## Windows (WSL2)

Native Windows is not supported. Use WSL2 and install Node.js and pnpm *inside*
the Linux distribution. `command -v pnpm` must not print a path under `/mnt/c`:
the Windows pnpm installs Windows binaries that do not work in WSL2.

## Replay mode disclosure

`nightaudit replay` gives a fork a steady flow of "daily merges" for demos. It takes the
next commit from the upstream project, cherry-picks it onto the fork's `main` and pushes
it, once per interval.

**Replayed commits are real upstream history, not new work.** The code, message and author
are those of the upstream commit. Only the timing and the commit SHA are ours, and each
message ends with `(cherry picked from commit <upstream sha>)`, so every commit can be
traced. Any demo that uses replay says so.

```sh
git remote add upstream https://github.com/unjs/ufo.git
nightaudit replay --upstream upstream/main --from <sha> --count 18 --interval 20m
nightaudit replay --once                    # one more commit, then stop
```

- Replay starts with the commit **after** `--from`. A merge counts as one commit.
- Run it in the fork, with a `nightaudit.yml`. It pushes to the `mainBranch` of `origin`,
  never with force, and does not touch your checkout or your local `main`.
- Its position is kept in `.nightaudit/replay.jsonl`. Start it again and it continues;
  `--upstream` and `--from` are then optional. `--count` counts from each start.
  After resetting the fork's `main`, delete that file to start over.
- A commit that does not apply cleanly, or that changes nothing, is recorded, skipped and
  not counted. The next one is tried right away.
- `--interval` takes `s`, `m` or `h` and defaults to `20m`. Failed fetches and pushes of
  `main` are retried for about five minutes.
- On GitHub, pushing a commit that changes a workflow file needs a token with the
  `workflow` scope.

## AI tools used

- **Tirion** is the build tool: `autobuild.sh` runs it headless, one ticket at a time.

## Licence

[MIT](LICENSE)
