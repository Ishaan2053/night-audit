# Instructions for coding agents

This repo is **Night Audit**. Read `PLAN.md` before any work. It is the source
of truth for scope, architecture and guardrails.

## How work arrives

`autobuild.sh` hands you one ticket from `TICKETS.md` at a time. The ticket rules in this section,
including `docs/BLOCKERS.md`, apply only to work started by `autobuild.sh`; any other job, such as a
nightly Night Audit fix, follows its own prompt and changes only the files named there.

- Implement exactly that ticket. Do not start later tickets.
- Do not commit, push, create branches or open pull requests. The script does that.
- Never ask a question. If you are blocked, append the blocker to
  `docs/BLOCKERS.md` (what you tried, what is missing) and stop.
- Before you finish, run the ticket's verify command and fix what fails.

## Stack

- TypeScript, strict mode, ES modules, Node >= 22.18.
- pnpm. Vitest for tests. ESLint. No default exports.
- `pnpm check` runs lint, typecheck and tests with coverage. It must pass.
- Runtime dependencies stay few. Prefer the standard library.

## Rules

1. **Do not guess library APIs.** For Omega, read the installed type
   definitions under `node_modules/@future-agi/` and the cookbook recipes named
   in the ticket (https://github.com/future-agi/omega/blob/main/examples/cookbook/README.md,
   docs at https://docs.futureagi.com/docs/omega). For Tirion, run
   `tirion help <topic>`. For StrykerJS, mutmut, the SonarQube Web API and `gh`,
   read their docs or `--help`. If an API in a ticket does not exist, use what
   does exist and note the difference in `docs/DECISIONS.md`.
2. **Every external effect is idempotent.** Creating a PR, merging, posting to
   Slack and committing a report all go through the ledger's effect keys.
3. **Secrets come from environment variables only.** Never write a token to a
   file, a log, a test fixture or a report.
4. **Tests accompany code.** Each module has unit tests. Tests that need live
   services are skipped unless `NIGHTAUDIT_LIVE=1`.
5. **No network in unit tests.** Use fakes for GitHub, SonarQube, Slack, Tirion
   and the model.
6. **Shelling out** uses argument arrays, never string interpolation into a
   shell, with a timeout on every child process.
7. **Keep SonarQube clean.** No new issues on new code; the quality gate on
   `main` must stay green. Keep functions small; cover new code with tests.
8. **Paths**: everything works on Linux and macOS. No Windows-only code.
9. Keep `README.md` section "AI tools used" accurate: Tirion is the build tool;
   list anything else.
10. **Name the registry in install commands.** Tirion's network approval matches
    hosts that appear in the command text, so a plain `pnpm add` can be blocked in
    unattended runs. Pass `--registry=https://registry.npmjs.org/` to every npm or
    pnpm command that uses the network (`pnpm add`, `pnpm install`, `npm view`).

## Layout

```
src/cli/            command entry points
src/config/         nightaudit.yml schema and loader
src/init/           nightaudit init: detection and templates
src/ledger/         step and effect ledger
src/git/            git, worktrees, GitHub
src/replay/         replay mode and its plan
src/schedule/       nightly schedule through cron
src/adapters/       language adapters (typescript, python)
src/sonar/          SonarQube client
src/tirion/         headless Tirion bridge
src/agents/         Omega agents on a Claude plan
src/review/         reviewer: a second agent advises on Tirion's work
src/pipeline/       Omega workflow and stages
src/report/         markdown, slack, html
src/heartbeat/      heartbeat log, run log
src/drill/          pull-the-plug drill and its fixture
src/demo/           nightaudit demo: the sample repository
src/doctor/         doctor: checks of the machine and the repository
scripts/            spikes, drills, fork setup and reset, evidence page, test reporters
test/fixtures/      tiny sample repos
docs/               DECISIONS.md, BLOCKERS.md, SPIKES.md, BUILD_LOG.md
```
