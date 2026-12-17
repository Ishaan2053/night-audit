# Tickets

`autobuild.sh` reads this file. Each ticket starts with `## T<nn> · <title>` and
has a `Kind:` line (`agent` or `manual`). Agent tickets have a `Verify:` line
holding one shell command in backticks, and may have a `Needs:` line listing
tickets that must be done first. The only manual tickets are T00 and T02 (both
completed by `setup.sh` / `prepare.sh`) and T20 at the very end, so T03–T19 run
unattended.

## T00 · Machine and accounts
Kind: manual

- [ ] WSL2 Ubuntu on the D: drive; Node >= 22.18, pnpm, git, jq, gh, python3-venv installed.
- [ ] `omega doctor` passes. `tirion doctor` passes; a provider is configured (Claude plan, API key, or local model).
- [ ] `gh auth login` done. Empty public repo `night-audit` created and cloned; `PLAN.md`, `AGENTS.md`, `TICKETS.md`, `autobuild.sh` committed to `main` and pushed.
- [ ] Asked on Discord whether participants get Sonar Vortex access.
- [ ] Laptop sleep disabled on mains power.

## T01 · Scaffold the project
Kind: agent
Verify: `pnpm install && pnpm check`

Create the TypeScript project described in `AGENTS.md`.

- `package.json` (name `night-audit`, bin `nightaudit`, `engines.node >=22.18`), pnpm, strict `tsconfig.json`, ESLint, Vitest with lcov coverage to `coverage/lcov.info`.
- Script `check` = lint + typecheck + `vitest run --coverage`.
- `src/cli/index.ts` with a command parser and stub commands `init`, `run`, `status`, `report`, `replay`, `drill`; `--version`; a unit test for the parser.
- `.gitignore` including `.autobuild/`, `.nightaudit/`, `coverage/`, `node_modules/`, `.env*`.
- `sonar-project.properties` (sources `src`, tests `test` and `**/*.test.ts`, `sonar.javascript.lcov.reportPaths=coverage/lcov.info`; leave `sonar.organization` and `sonar.projectKey` as clearly marked placeholders).
- `.github/workflows/ci.yml`: on push to `main` and on pull requests; install, `pnpm check`, then the official SonarQube Cloud scan action using `secrets.SONAR_TOKEN`, with `fetch-depth: 0`. The scan step is skipped when the secret is absent.
- `README.md` stub with sections: What it does, Agents, How to run, Windows (WSL2), Replay mode disclosure, AI tools used (Tirion as the build tool), Licence (MIT) plus `LICENSE`.
- Empty `docs/DECISIONS.md`, `docs/BLOCKERS.md`, `docs/SPIKES.md`.

## T02 · SonarQube Cloud and repo secrets
Kind: manual

Done by `prepare.sh`, which marks this ticket finished. For reference it:

- validates the SonarQube token, finds the organisation and the `night-audit` project key
- turns automatic analysis off (or tells you to switch it off in Administration > Analysis Method)
- stores `SONAR_TOKEN` as a GitHub Actions secret
- writes the real `sonar.organization` and `sonar.projectKey` into `sonar-project.properties`
- waits for CI on `main` and reads the quality gate

## T03 · Write the two spikes
Kind: agent
Needs: T01
Verify: `pnpm check`

Add `@future-agi/omega-core` and `@future-agi/omega-sdk`. Read cookbook recipes 39 (checkpointed workflow), 40, 41 and 52 first.

- `scripts/spike-resume.ts`: a three-step checkpointed Omega workflow on a file store under `.nightaudit/spike/`. Each step appends one line to `spike.log` through an idempotency key and sleeps 20 s. Running the script again after `kill -9` must continue at the unfinished step and never repeat a finished one. Works with no model call where Omega allows a pure tool step; otherwise uses the configured model with a one-word prompt.
- `scripts/spike-tirion-bridge.ts`: uses Omega's command-line subagent support (recipe 52) to run `tirion --prompt "Reply with the single word READY" --mode ask --format result-json --prompt-permission-mode fail-on-ask --timeout 120`, parses the JSON and prints `final_text`, `outcome`, `session_id`, and the exit code.
- `package.json` scripts `spike:resume` and `spike:bridge`.
- `docs/SPIKES.md`: how to run each spike, what a pass looks like, a results table left empty.
- Unit tests for the pure helpers (JSON parsing, exit-code mapping). Spikes themselves are not run in `pnpm check`.

## T04 · Run the spikes and record results
Kind: agent
Needs: T03
Verify: `pnpm check && grep -Eq '^resume: (PASS|FAIL|BLOCKED)' docs/SPIKES.md && grep -Eq '^bridge: (PASS|FAIL|BLOCKED)' docs/SPIKES.md`

Run both spikes yourself and record what happened. No human will help.

- Resume spike: start `pnpm spike:resume` in the background, `kill -9` it during step 2, run it again to the end. Pass = `spike.log` has exactly three lines and none is repeated.
- Bridge spike: run `pnpm spike:bridge` with a 5 minute limit. Pass = it prints READY and exit code 0.
- Write the outcome into `docs/SPIKES.md` as two lines that start exactly with `resume: ` and `bridge: `, each followed by `PASS`, `FAIL` or `BLOCKED` and one sentence. `BLOCKED` means the environment stopped the test (no model credentials, the sandbox refused to start a nested Tirion, no network); say exactly what was refused.
- On `FAIL`: pick the fallback from `PLAN.md` section 9, record it in `docs/DECISIONS.md`, and change the spike so the fallback approach passes. Later tickets follow `docs/DECISIONS.md`.
- Never wait on a hung command: every command you start here has a timeout.

## T05 · Config and `nightaudit init`
Kind: agent
Needs: T01
Verify: `pnpm check`

- `src/config/`: schema for `nightaudit.yml` exactly as in `PLAN.md` section 6, with defaults and clear validation errors (field path + reason). Loader reads YAML and resolves secrets from environment variable names only.
- `nightaudit init`: detects language and test runner, writes `nightaudit.yml`, and if missing writes `sonar-project.properties` and a CI workflow for the target repo that runs tests with coverage and the SonarQube scan. Never overwrites an existing file; prints what it skipped.
- Unit tests: defaults, each validation error, init on TypeScript and Python fixtures under `test/fixtures/`.

## T06 · Ledger and idempotent effects
Kind: agent
Verify: `pnpm check`

- `src/ledger/`: append-only `.nightaudit/ledger.jsonl`, written with write-to-temp + fsync + rename, or append + fsync; tolerant of a truncated last line.
- Step API: `begin(key)`, `complete(key, result)`, `park(key, reason)`, `status(key)` where key is `sha:stage`.
- Effect API: `once(effectKey, fn)` runs `fn` only if the key has no recorded success; an effect recorded as started but not finished calls a caller-supplied `reconcile()` (for example: look up the PR by head branch) instead of running again.
- `lastAuditedSha()`, `queue()`, `parked()`.
- Unit tests including: crash between begin and complete; truncated file; two processes (file lock, second one exits with a clear message).

## T07 · Git and GitHub layer
Kind: agent
Verify: `pnpm check`

- `src/git/`: commits on `main` after a SHA (oldest first, merges flattened to first parent); changed files and changed line ranges per commit (added/modified lines only, from `git diff -U0`); author and co-author trailers with an `isAgentAuthored` heuristic (trailers and known bot names).
- Worktrees: create/remove a worktree per fix branch under `.nightaudit/worktrees/`; always removed in `finally`.
- GitHub through `gh` with argument arrays: find PR by head branch, create PR, read checks, squash-merge, comment. All create/merge calls go through ledger effects with `reconcile`.
- `isTestOnlyDiff(paths, adapter)`.
- Unit tests against a temporary git repo; `gh` behind an interface with a fake.

## T08 · Replay mode
Kind: agent
Needs: T06, T07
Verify: `pnpm check`

`nightaudit replay --upstream <remote/branch> --from <sha> --count N --interval 20m`: cherry-picks the next upstream commit onto `main` and pushes, once per interval, so a fork has real "daily merges". Keeps its position in the ledger, skips commits that do not apply cleanly (recorded), stops after N. `--once` applies a single commit. README "Replay mode disclosure" explains that replayed commits are real upstream history. Unit tests on a temporary repo with a fake clock.

## T09 · Adapter interface and TypeScript adapter
Kind: agent
Verify: `pnpm check`

- `src/adapters/types.ts`: `detect(repo)`, `install()`, `runTests()`, `baselineFlaky(runs=2)`, `mutate(ranges, budget)`, `isTestPath(path)`, `testFileFor(sourcePath)`. `mutate` returns mutants with file, line, mutator, status (`killed | survived | timeout | no-coverage | error`), replacement text.
- `src/adapters/typescript.ts`: detects Vitest or Jest and the package manager; runs StrykerJS programmatically or by CLI with a generated config: `testRunner`, **`plugins` listing the runner plugin explicitly**, `reporters: ["json"]`, `concurrency` from `budgets.mutationWorkers`, `coverageAnalysis: "perTest"`, and one `--mutate "file:start-end"` entry per changed range. Parses the JSON report. Installs Stryker into a temp tool directory when the target repo lacks it; never edits the target's `package.json` on `main`.
- Caps mutants at `budgets.mutantsPerCommit` (ranges trimmed, recorded as "budget").
- Fixture `test/fixtures/ts-sample/` with one deliberately weak test so one mutant survives. Unit tests parse recorded Stryker JSON; one live test (skipped unless `NIGHTAUDIT_LIVE=1`) runs Stryker on the fixture.

## T10 · Python adapter
Kind: agent
Needs: T09
Verify: `pnpm check`

- `src/adapters/python.ts`: detects pytest (`pyproject.toml`, `pytest.ini`, `tox.ini`), creates a venv under `.nightaudit/venv/`, installs the project with its test extras and mutmut.
- Maps changed line ranges to enclosing functions/methods with a small Python helper using `ast` (`scripts/py_changed_functions.py`), then runs `mutmut run "<module>.x_<func>*"` with `--max-children`, config supplied through a generated `[tool.mutmut] source_paths` without committing it. Reads results in machine-readable form.
- First confirms mutmut's clean run passes. If it fails, retries with `process_isolation = "forkserver"`; if it still fails, returns status `unsupported` with the captured reason so the commit is parked, never guessed.
- Fixture `test/fixtures/py-sample/` with a weak test. Unit tests for range-to-function mapping and result parsing; live test behind `NIGHTAUDIT_LIVE=1`.
- Record in `docs/DECISIONS.md` what was needed to make mutmut's clean run pass on `python-humanize/humanize`, or why cosmic-ray was chosen.

## T11 · SonarQube client
Kind: agent
Verify: `pnpm check`

`src/sonar/`: SonarQube Cloud Web API with `SONAR_TOKEN`: issues on new code for a pull request and for `main` (filtered to files and lines a commit touched), quality gate status for a PR and for `main`, and `waitForAnalysis(prOrBranch, commitSha, timeout)` polling with backoff. Typed results; 401/403/429 mapped to clear errors with retry on 429. Fake server in unit tests. Note in `docs/DECISIONS.md` that the Free plan analyses only `main` and PRs targeting `main`.

## T12 · Tirion bridge
Kind: agent
Needs: T03
Verify: `pnpm check`

`src/tirion/`: `runTirion({ cwd, promptFile, timeoutSec, resumeSessionId, maxModelRequests })` built on the T03 bridge spike. Always passes `--mode build --format result-json --prompt-permission-mode fail-on-ask`. Maps exit codes: 0 done; 75 retry with backoff (max 3) using `--resume`; 143 one resume then park; 1 inspect `outcome`/`exit_classification` (`permission_fail` and `budget_cap` park with that reason). Passes Vortex env vars through when set and checks `tirion vortex status` once per run. Prompt builders for two jobs: "write tests that kill these surviving mutants" (includes mutant list, the never-weaken rule, test-paths-only rule) and "fix these SonarQube issues on lines you may touch". Unit tests with a fake `tirion` executable.

## T13 · Guardrails and merge policy
Kind: agent
Needs: T09
Verify: `pnpm check`

`src/pipeline/guardrails.ts`, pure functions with exhaustive unit tests:

- `decideMerge(policy, diffPaths, adapter, ciGreen, gatePassed)` -> `merge | leave-pr | park` with a reason. `tests-only` never merges a diff with a non-test path.
- `classifyNewTestFailure`: a newly written test failing on unmodified source -> `suspected-bug` (keep the test in a parked PR; never edit it to pass).
- Budget tracker (minutes, mutants, Tirion runs per commit) and `maxAttemptsPerMutant` -> `unkilled-skipped`.
- Flaky set from `baselineFlaky` excluded from kill accounting.

## T14 · The Omega workflow
Kind: agent
Needs: T06, T07, T09, T11, T12, T13
Verify: `pnpm check`

`src/pipeline/`: the six stages from `PLAN.md` section 4 as a checkpointed Omega workflow (pattern from T03), one step per `commit x stage`, each step wrapped in ledger `begin/complete/park` and each external effect in `once`. Stages call the modules from T07, T09–T13. Fix work happens in a worktree on branch `nightaudit/<shortsha>-<stage>`; the PR targets `main`; Gatekeeper waits for CI and `waitForAnalysis`, then applies `decideMerge`. Retry policy for provider 429. Approval policy auto-refuses. A stage error parks that commit and the run continues with the next. `nightaudit run` wires it up; second start while a run is alive exits cleanly. Unit tests run the whole workflow with fakes for git host, Sonar, Tirion and adapter, including a kill between every pair of stages followed by a restart.

## T15 · Reports
Kind: agent
Needs: T06
Verify: `pnpm check`

`src/report/`: builds the content in `PLAN.md` section 7 from the ledger alone. Outputs: `reports/YYYY-MM-DD.md` (committed through a ledger effect), Slack webhook message (effect, once per night), `reports/YYYY-MM-DD.html` as one self-contained file (inline CSS, no external requests, 1200x630 card section at the top for a screenshot). Quiet-day wording. Snapshot tests for all three; a secret-leak test asserting no token-like string appears.

## T16 · Run loop, heartbeat and the drill
Kind: agent
Needs: T14
Verify: `pnpm check`

- `nightaudit run --hours N`: keeps polling for new commits until the time is up; idle polls log "nothing merged".
- Heartbeat: one JSON line per minute to `.nightaudit/run-YYYY-MM-DD.log` and a readable `reports/runlog-YYYY-MM-DD.md` (start, each step with timestamps, restarts, gaps longer than 3 minutes flagged honestly).
- `nightaudit status`.
- `nightaudit drill` and `scripts/pull-the-plug.sh`: start a run on a fixture, `kill -9` during the Fixer stage, restart, then assert from the ledger and the fake/real GitHub that no step ran twice and no duplicate PR exists; prints a PASS/FAIL table.
- Unit tests with a fake clock.

## T17 · Nightly schedule
Kind: agent
Needs: T16
Verify: `pnpm check`

`nightaudit schedule install --at 23:00 --hours 7` following cookbook recipe 41 (cron entry + Omega due-run + worker); `schedule remove`; `schedule status`. Writes nothing outside the user's crontab entry tagged `# nightaudit` and `.nightaudit/`. Documented for WSL2 (cron service must be running). Unit tests on crontab text generation.

## T18 · Forks and their SonarQube projects
Kind: agent
Needs: T05, T08
Verify: `pnpm check && test -x scripts/setup-forks.sh && test -f docs/FORKS.md`

`GITHUB_TOKEN`, `SONAR_TOKEN` and `SONAR_ORGANIZATION` are in the environment. Use `gh` and the SonarQube Cloud Web API (`https://sonarcloud.io/api`). Never print or store a token.

Write `scripts/setup-forks.sh` (safe to run twice) and run it. For `unjs/ufo` and `python-humanize/humanize` it:

- forks the repo if the fork is missing (`gh repo fork --clone=false`), clones it under `~/code/forks/`, adds the `upstream` remote
- enables GitHub Actions on the fork through the REST API
- creates the SonarQube project if missing (`api/projects/create`, key `<organization>_<repo>`) and sets the `SONAR_TOKEN` Actions secret on the fork
- runs `nightaudit init`, commits the generated files to `main`, pushes, waits for the workflow, reads the quality gate
- for the ufo fork only, first resets `main` to the parent of upstream commit `5cd9e67` and force-pushes, so replay can feed that fix first. These forks exist only for the demo.

Write `docs/FORKS.md`: one row per fork with URL, SonarQube project key, `main` SHA, CI result and gate status. Anything the APIs refuse (for example switching automatic analysis off) goes under a heading "Needs a human" with the exact click path; then carry on.

## T19 · End-to-end acceptance and docs
Kind: agent
Needs: T14, T15, T16, T18
Verify: `pnpm check`

- `test/e2e/` (behind `NIGHTAUDIT_LIVE=1`) and `docs/ACCEPTANCE.md` with exact commands for: (a) ufo fork, replay `5cd9e67`, expect about 17 mutants with one survivor near `src/utils.ts:333`, a Tirion-written test PR, gate passed, tests-only merge, report produced; (b) py-sample fixture through the Python adapter; (c) the drill.
- Finish `README.md`: what it does, the six agents and which tool does what (Omega / Tirion / SonarQube), install, quick start, config reference, merge policies and guardrails, Windows via WSL2, replay disclosure, AI tools used, limits. Add `docs/DEMO.md` with the video outline from `PLAN.md` section 11 and `docs/SUBMISSION.md` with the qualification checklist.
- Run `nightaudit init` and a short `nightaudit run` on this repo itself; record the result in `docs/ACCEPTANCE.md`.

## T20 · Official run, video, submission
Kind: manual

- [ ] Official run on the ufo fork: `nightaudit replay --count 18 --interval 20m` in one terminal, `nightaudit run --hours 7` in another. Hands off for the whole run.
- [ ] Commit `reports/` and the run log. Confirm the quality gate is Passed on `main` of `night-audit`.
- [ ] Record the video (3 minutes or less) following `docs/DEMO.md`.
- [ ] Submit on the WeMakeDevs project page: repo, SonarQube project link, run log, video. Before Dec 23, 11:59 PM IST.
