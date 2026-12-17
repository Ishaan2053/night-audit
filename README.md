# Night Audit

**Your agents ship all day. This checks their work all night.**

> Status: early scaffold. Only `nightaudit init` and `nightaudit replay` are implemented so far.

## What it does

Night Audit is a CLI you run in a repository with one config file. Each night it
will take the commits merged to `main` since the last run and audit each one with
checks that are too slow for a pull request: SonarQube new-code issues, and
mutation testing on the changed lines. It repairs what fails, merges nothing
unless the SonarQube quality gate passes, and leaves a report for the morning.

## Agents

The planned pipeline runs on Omega, one step per commit and stage:

| Agent | Job |
|---|---|
| Intake | Lists the commits on `main` since the last audited one |
| Analyst | Collects SonarQube new-code issues for the commit |
| Mutator | Runs mutation testing on the changed lines |
| Fixer | Runs Tirion headless to write tests and fixes on a branch |
| Gatekeeper | Opens the pull request, waits for CI and the quality gate, applies the merge policy |
| Reporter | Writes the morning report |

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
