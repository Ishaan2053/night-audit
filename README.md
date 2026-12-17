# Night Audit

**Your agents ship all day. This checks their work all night.**

> Status: early scaffold. Only `nightaudit init` is implemented so far.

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

Needs Node.js 22.18 or newer and pnpm, on Linux or macOS.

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

`nightaudit replay` will feed existing upstream commits onto a fork's `main` at an
interval, to give demos a steady flow of merges. Replayed commits are real upstream
history, not new work, and any demo that uses replay will say so.

## AI tools used

- **Tirion** is the build tool: `autobuild.sh` runs it headless, one ticket at a time.

## Licence

[MIT](LICENSE)
