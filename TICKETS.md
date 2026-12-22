# Tickets

`autobuild.sh` reads this file. Each ticket starts with `## T<nn> · <title>` and
has a `Kind:` line (`agent` or `manual`). Agent tickets have a `Verify:` line
holding one shell command in backticks, and may have a `Needs:` line listing
tickets that must be done first. The order in this file is the build order.

T00–T19 are done. T21–T54 run unattended, then the build stops at T55, a manual
rehearsal. After it, T56–T78 run unattended up to T20, the official run. The
reasons for this plan are in `docs/ROADMAP.md`.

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

## T21 · Tracing is off unless asked
Kind: agent
Verify: `timeout 1200 pnpm check`

Omega sends traces to Future AGI as soon as `FI_API_KEY` and `FI_SECRET_KEY` are in `process.env`. That includes the drill and unit tests. Tracing must depend only on the environment that the command is given.

- New `src/trace.ts`: `traceSink(env: Env, local?: TraceSink): TraceSink` returns `attachFutureAgiTracing(local, env)`. `local` defaults to `new InMemoryTraceSink({ maxEvents: 10_000 })`. All names come from `@future-agi/omega-core`. Without both keys in `env`, Omega returns `local` itself.
- Trap: `new OmegaRuntime()` attaches Future AGI again from `process.env`, unless it gets `autoTracing: false`. That option does not switch off a sink passed as `trace`.
- `src/pipeline/types.ts`: `PipelineDeps` gets `trace?: TraceSink`. Undefined means in memory only.
- `src/pipeline/workflow.ts`: `runBatch` takes the sink as an optional last argument and builds the runtime with `autoTracing: false` and, when given, `trace`. `src/pipeline/run.ts` hands over `deps.trace`. The steps do not change, so `FORMAT` stays 1.
- `src/cli/run.ts`: `runIn` sets `trace: traceSink(env)`, from its `env` argument and never from `process.env`.
- `src/schedule/nights.ts`: its runtime gets `autoTracing: false` and no sink. The `run` process it starts traces itself.
- Secrets: `Secrets` in `src/config/load.ts` gets `futureAgiKey` (`FI_API_KEY`) and `futureAgiSecret` (`FI_SECRET_KEY`), so reports mask them. Add both variable names to `SECRET_ENV` in `src/adapters/shared.ts`.
- `vitest.config.ts`: add `OMEGA_FI_TRACING: "off"` to `env`.
- README: a row for the two keys in the table of secrets (optional, send Omega traces to Future AGI) and one sentence that nothing is sent without them. Short entry in `docs/DECISIONS.md`, which also says that `OMEGA_TRACE_FILE` and `OTEL_EXPORTER_OTLP_ENDPOINT` no longer have an effect.

Unit tests, without network:

- `traceSink({}, local)` is `local`, also when `process.env` has both keys (`vi.stubEnv`, with `OMEGA_FI_TRACING` empty). With made-up keys in the `env` argument it is another sink. Record nothing in it, and call `closeFutureAgiTracing()` afterwards.
- With the keys only in `process.env` and a stubbed `fetch` that fails the test, a `World` run makes no request.
- `runBatch` with an in-memory sink records `workflow.step.finished`.
- A report masks a made-up FI key.

Done when both `OmegaRuntime` instances have `autoTracing: false`, and only a command whose own environment has both keys can send a trace.

## T22 · mutmut test ids stay stable
Kind: agent
Verify: `timeout 1200 pnpm check && grep -q disable_test_id_escaping src/adapters/mutmut.ts`

Some Python commits look audited although no mutant was tested. When a test uses `ids=str` with non-ASCII values, pytest escapes the ids again at every collection in the same process. mutmut runs pytest several times in one process, so the tests it selected are "not found", and every mutant ends with exit code 35, which we store as `error`.

- `src/adapters/mutmut.ts`, `mutmutConfig`: append `"-o"` and `"disable_test_id_escaping_and_forfeit_all_rights_to_community_support=true"` to `pytest_add_cli_args`, as two list items. This was run with mutmut 3.10.0 and pytest 9.2.0, with both values of `process_isolation`: the mutants changed from `error` to `killed`. Say in a comment why it is there.
- `src/pipeline/mutator.ts`: when there is at least one mutant and all of them are errors, log `warning: the mutation tool could not test any of the N mutants`. The step still completes.
- `src/report/build.ts`: new field `untested: string[]` in `NightReport`, with the short SHAs of the commits whose `counts.errors` is above 0 while killed, survived and flakyKills are all 0. `src/report/content.ts`: add a note next to the existing notes about mutants: `No mutant of <sha> could be tested, so nothing is known about its tests.` Reports without such a commit keep their text, so the existing snapshots do not change.

Unit tests: the exact text of the generated `pyproject.toml` in `test/adapters/mutmut-report.test.ts`; a `World` run whose adapter returns only `error` mutants logs the warning and ends with the commit done; one error among killed mutants gives no warning; the note is in the Markdown and HTML of such a night.

Live test: extend `test/adapters/python.live.test.ts`. In its temporary copy, add a function and a test with `@pytest.mark.parametrize(..., ids=str)` and a value such as `"10\u207b\u00b2"`, then expect mutants with status `killed` and none with `error`. Add its command to `docs/ACCEPTANCE.md`. It runs only with `NIGHTAUDIT_LIVE=1`, from the operator's terminal. Do not run it here: the sandbox cannot install Python packages.

Done when `pnpm check` passes and `docs/DECISIONS.md` has an entry that names the option, the reason, and that pytest does not support it officially.

## T23 · Ledger format for retries and evidence
Kind: agent
Verify: `timeout 1200 pnpm check`

Later tickets retry failed steps and keep more evidence. Change the ledger format once, with all readers. Nothing writes the new entries yet.

Format, in `src/ledger/entries.ts`:

- `type FailureCause = "machine" | "commit"`.
- Parked step: optional `cause?: FailureCause` and `result?: JsonValue`.
- New step state `retrying` with `reason`. Not allowed for effects.
- New event `{ type: "retry"; sha; from: CommitStage }`. Move `COMMIT_STAGES` and `CommitStage` here and re-export them from `src/pipeline/types.ts`. Reject an unknown stage or cause.

`src/ledger/ledger.ts`:

- `park(key, reason, extra?: { cause?; result? })`
- `markRetrying(key, reason)`: only for a started step. `begin` then works again.
- `retry(sha, from)`: only for a finished commit.

Readers:

- `view.ts`: `retry` forgets the step states of that commit from `from` onwards, puts it back in `queue()`, and removes its earlier entries from `parked()`. Effects stay. `StepStatus` and `ParkedStep` get the new fields.
- `src/report/night.ts`, `finishedCommits`: keeps the first finish today. A `retry` must delete it: the night of the last finish counts.
- `src/report/redact.ts`: redact the reason of `retrying`, and the reason **and result** of `parked`.
- `src/heartbeat/steps.ts`: a run can end as `retrying`, with time and reason. `openStep` still returns such a run: otherwise the heartbeats count the wait as "nothing was merged". A new start marks the earlier run `interrupted` only if it was `open`. `run-log.ts` shows `failed, tried again: <reason>`.
- `src/drill/checks.ts`, `repeated`: `retrying` does not finish a step, and a `retry` event has no key.
- `src/pipeline/steps.ts`: `attempt` counts only `started` entries.

Unit tests: round trip of each new entry through a reopened ledger; old lines still load; invalid ones are rejected; park, retry, finish gives one finish and an empty `parked()`; a commit parked one night and retried the next is still parked in the rebuilt report of the first night; a planted token in a parked result is redacted; a second start after `parked` is not "interrupted".

Done when no existing snapshot changes. Add an entry to `docs/DECISIONS.md`: the format, that "parking is final" (T06) now has an exception, and that an older version cannot read a ledger with the new entries.

## T24 · Classify failures
Kind: agent
Needs: T23
Verify: `timeout 1200 pnpm check`

Today a full disk parks a commit as firmly as a broken test. This ticket adds a pure classifier; T25 and T26 use it. No behaviour changes yet.

New `src/pipeline/failure.ts`:

- `type Failure = { cause: FailureCause; retry: boolean }` (`FailureCause` is in `src/ledger/entries.ts`). `retry` means: trying again within minutes can help.
- `class StepFailure extends Error` with `failure: Failure` and optional `result?: JsonValue`. It is the only error class that carries a cause or a result to the ledger.
- `classifyFailure(error: unknown): Failure`
- `classifyTirion(run: TirionRun): Failure | undefined`; undefined when it is not a machine problem.
- Move `isProviderBusy` and its pattern here from `ask-tirion.ts`, unchanged.

Give `CommandError` in `src/git/command.ts` readonly `label` and `timedOut`.

Rules for `classifyFailure`, outermost known error first, then `error.cause`. An `AggregateError` is machine if any member is.

- Machine, retry: `SonarError` `unavailable` or `rate-limited`; `RemoteError`; git, gh and install commands that timed out or have a network problem (pattern in `remote-retry.ts`); any command or Node error with EXDEV, `Invalid cross-device link`, ENOSPC, `No space left on device`, ENOMEM, EMFILE or `failed (SIGKILL)`.
- Machine, no retry: `SonarError` `timeout` (it has waited 30 minutes), `unauthorized`, `forbidden`; git or gh sign-in errors, also inside a `RemoteError`; a missing program (`<name> not found in /...`).
- Installs (labels `npm`, `pnpm`, `yarn`, `pip install`, `python -m venv`) are machine with retry, unless the text has ERR_PNPM_OUTDATED_LOCKFILE, EUSAGE, ERESOLVE, ETARGET, `No matching version` or `requires a different Python`. Search `stdout` too: pnpm prints errors there.
- Commit: everything else, so that nothing loops. That includes a push with `[rejected]` or `[remote rejected]`, and timeouts or "connection" texts of test runners, StrykerJS and mutmut.

`classifyTirion`: `connection-lost`, `interrupted` and a busy provider are machine without retry, because the callers have already waited.

Unit tests: one table with a row per rule, including a `SonarError` `timeout` whose cause is `unavailable` (no retry), a vitest timeout (commit), and a `RemoteError` around a rejected push (commit).

Done when the table passes and the existing tests are unchanged. Add a short entry to `docs/DECISIONS.md`.

## T25 · Wait out plan limits
Kind: agent
Needs: T24
Verify: `timeout 1200 pnpm check && grep -q planWaitHours README.md`

A plan limit can last hours. Most of its messages are not recognised today, so every commit would be parked. Wait instead.

- `isProviderBusy` (`src/pipeline/failure.ts`): replace the pattern with
  `/\b429\b|rate.?limit|too many requests|overloaded|at capacity|didn['’]t take the request|(?<!disk )quota|(?:session|weekly|opus|sonnet|plan(?:['’]s)?|usage|spend(?:ing)?) limit/i`.
  Test only the `detail` of a run with reason `failed`.
- `askTirion`: after a refusal wait 1, 5 and 15 minutes, then try every 20 minutes until `budgets.planWaitHours` have passed since the first refusal. Continue the session. Refused tries do not count as `tirionRuns`. Do not parse reset times. Log each wait with the time of the first refusal. `connection-lost` keeps today's waits of 1, 5, 15 and 30 minutes.
- Still refused after that: throw a `StepFailure` with cause machine, no retry.
- Keep finished work. `killMutants`: if an earlier attempt was accepted, return that fix with a note. `fixerStage`: if the first fix is `ready` or `suspected-bug` and the second job throws a `StepFailure`, record the second as parked, with a new optional field `cause`.
- `deps.timeUp` becomes true: stop waiting (check every minute of the 20) and leave the step open. `recordStep` writes nothing and returns `"open"`. `runCommitStep` must then skip every stage whose previous stage is not done, or the Gatekeeper parks the commit.
- `src/pipeline/run.ts`: a batch id whose `<id>:reporter` step is finished gets a suffix (`batch-<sha>-r2`, ...).
- `budgets.planWaitHours`: default 6, whole number, 0 allowed (only the three short waits). `schema.ts` has only `POSITIVE_INTEGER`, so add a rule. Also `init/templates.ts`.

Unit tests: matched: `quota exhausted; resets in 2h`, `Your Claude plan's limit is reached`, `is out of quota`, `weekly limit reached`, `You've hit your session limit`; not matched: `Disk quota exceeded`, `context limit reached`, `turn limit reached`. With the fake clock: a limit of 5 hours ends in a merged fix and one counted run; a longer one parks (replaces the test that expects five starts); with `hours`, the time ends during the wait, nothing is parked, and the next run finishes the commit.

Update the README configuration table and "Merge policies and guardrails" (a wait holds up the whole queue), and `docs/DECISIONS.md`. Done when the tests pass.

## T26 · Retry machine failures
Kind: agent
Needs: T24
Verify: `timeout 1200 pnpm check`

A failed installation should not cost a commit its audit. Steps that fail because of the machine are tried again; what waiting cannot fix is parked with its cause.

- `recordStep` in `src/pipeline/steps.ts`: on an error call `classifyFailure`. Machine with `retry`: `ledger.markRetrying(key, reason)`, log, wait 1, 5, then 15 minutes, `begin` again and run the stage with a new `attempt`. After 3 retries, park.
- Count the retries from the ledger (`retrying` entries of this key since the last `retry` event of the commit), so that a kill does not reset the limit.
- Park with `{ cause, result }`, where `result` comes from a `StepFailure`. If a step can be left open (T25), keep that path.

Keep the error type on the way up:

- `kill-mutants.ts` and `fix-issues.ts` turn a parked Tirion run into text. When `classifyTirion(run)` returns a failure, throw a `StepFailure` instead.
- `killMutants` must not lose an accepted earlier attempt: return that fix with a note.
- `fixerStage`: if the first fix is `ready` or `suspected-bug` and the second job throws, store the second as a parked fix with its `cause` (optional field on the parked `FixOutcome`; add it if missing).
- `gatekeeper.ts`: `waitForChecks` throws a `StepFailure` (machine, no retry) when CI did not finish on that head within 30 minutes. Red CI stays a commit problem.
- `handleFix` returns the failure with its text. The final error is machine only if **every** problem is, and retried only if every problem allows it.

Unit tests with `World` and the fake clock: an installation that fails once with EXDEV ends done; one that always fails is parked after 4 tries with cause machine; red CI parks at once with cause commit; CI that never finishes parks after one wait; a kill between retries keeps the count; a lost connection in the second fix still merges the tests of the first; a rejected SonarQube token parks without waiting.

Done when these pass. README: correct "Parking a commit is final" under "Limits" and add the retries to "Merge policies and guardrails". Add an entry to `docs/DECISIONS.md`.

## T27 · The retry command
Kind: agent
Needs: T26
Verify: `timeout 1200 pnpm check && grep -q 'nightaudit retry' README.md`

`nightaudit retry` puts a parked commit back in the queue; the next `run` does the work.

- `nightaudit retry <sha>`: a unique prefix of at least 7 characters among all commits that were ever queued (a parked one is no longer in `queue()`). `nightaudit retry --machine`: every commit parked with cause `machine`. Exactly one of the two, otherwise exit code 2. `parser.ts` allows positional arguments only for `actions`, so add a field for one argument.
- New `src/cli/retry.ts`; lazy parts as in `main.ts`. Open the ledger for writing only if the file exists, because `openLedger` creates it.
- Start stage: the parked one. If that is the Gatekeeper and the Fixer's result has a parked fix, start at `fixer`. Record it with `ledger.retry(sha, from)`.
- Refuse with exit code 1: unknown or ambiguous SHA; commit not parked; a fix in state `suspected-bug` (a person must judge it); a run is alive (`LedgerLockedError`). `--machine` lists and skips suspected bugs, and says so when nothing matches. Entries from before T26 have no cause and need the SHA.
- `fixerStage` after a retry: the view has forgotten the earlier result, so read the last `done` entry of `<sha>:fixer` from `ledger.entries()`. Reuse every fix that was not parked, unchanged; do only the parked source again. A new head for a branch whose `:push` effect is done would never be pushed, and the Gatekeeper would wait 30 minutes for it.
- `runCommitStep` skips a stage whose previous stage is not done, and `run.ts` gives a batch id whose reporter step is finished a suffix (`-r2`). Add both if T25 did not.
- `nightaudit status` shows `(machine)` at such parked commits and names the command.

Unit tests with `World`: park, retry, run: the commit finishes, with one pull request and one merge effect; a retry after one good and one failed fix asks Tirion only for the failed one; the report counts the commit once, in the new night; a retry while an interrupted batch exists; each refusal.

Done when these pass. README: command table and "Limits". Add an entry to `docs/DECISIONS.md`.

## T28 · Keep the planned end after a kill
Kind: agent
Verify: `timeout 1200 pnpm check && grep -q -e --fresh README.md`

`run --hours 7`, killed and started again with the same command, plans seven new hours. It should end when the first start said.

- `src/heartbeat/beats.ts`: a start beat gets optional `until` (ISO time).
- A new function finds the planned end: take the last start beat without a later `end` beat, also from an earlier night's file.
  - Its `hours` equals the given ones and its end is in the future: keep that end.
  - Its end has passed, but `nightOf(end)` is tonight: keep it too. The run then finishes a commit in progress, publishes and ends.
  - Otherwise: now plus `hours`.
  - A beat without `until` (older version): use `at` plus `hours`.
- Compute it in `src/cli/run.ts` after `openLedger`, so that a second start changes nothing, and before `withHeartbeat`, which writes the new start beat.
- `watch(deps, end: Date)` in `src/pipeline/watch.ts` replaces `watch(deps, hours)`.
- `run --fresh` ignores the earlier end. Without `--hours` it is a usage error (exit code 2).
- Publishing: `runIn` publishes only when this process finished a commit or the queue is empty. After a restart past the end, commits from before the kill would stay unreported. Publish also when a finished commit is not in any report yet; `nightsToReport` in `src/report/publish.ts` has that logic, but its fallback hides the answer, so split it.
- The run log says `until HH:MM`, with `(planned end kept after a restart)` where that is so.
- A clean end and a handled error both write `end`, so only a kill or Ctrl-C continues. `schedule tick` passes the remaining hours, which differ, so it starts fresh with the same end.

Unit tests with the fake clock: 6 hours, killed at 2, restarted at 3, killed and restarted again, ends at 6; restarted at 7: publishes the commits of before and starts no new commit; after a clean end: 6 new hours; other `--hours` or `--fresh`: new end; a run over noon; an old beat without `until`.

Done when these pass. README "Quick start" and the command table describe it; `docs/DECISIONS.md` notes that this replaces the T16 rule.

## T29 · Commit several report files at once
Kind: agent
Verify: `timeout 1200 pnpm check && grep -q 'info/exclude' README.md`

Only the Markdown report reaches GitHub; the HTML page stays on the machine that ran the audit. Commit both together, with a committer that later tickets use for a picture and the run log.

- `src/report/files.ts`: `reportCommitter(git, mainBranch, files, message)` with `files: readonly { path: string; content: string | Uint8Array }[]`, at least one. It makes **one** commit with all files. `find()` compares only the first file, which must be text: later files can differ in bytes between machines.
- `writeReportFile` takes `string | Uint8Array`. `reportPath` also accepts the extension `png`.
- `isReportPath` accepts `<night>.md`, `<night>.html`, `<night>.png` and `runlog-<night>.md` in the report directory, and nothing else. The Intake ignores a commit only when all its paths match; that rule stays.
- `commitMarkdown` in `src/report/publish.ts`: the Markdown first, then the HTML when `report.html` is on. The effect key stays `report-<hash of the Markdown only>`. The HTML has no clock value, so the same ledger gives the same page.
- If making the HTML fails, commit the Markdown alone and report the problem, as today.
- The HTML is still written into the checkout.

A trap for users: the checkout now has an untracked `reports/<night>.html` that also exists on `main`, so `git pull` stops there. README must tell them to add `reports/` to `.git/info/exclude` of the audited clone; git then replaces the local file without asking.

Unit tests: one report commit on `origin` has both files; publishing again makes no commit; killed between the push and the ledger entry, the restart finds the commit and makes none; with `report.html: false` only the Markdown; binary content arrives unchanged; a commit with only report files is not queued, one that also changes `src/` is; the table for `isReportPath`, including `notes.md`, another directory and `runlog-2026-13-40.md`. Adjust the existing expectation that `.html` is not a report path.

Done when these pass. README: "What you get in the morning" (GitHub shows HTML as source, not as a page). Add an entry to `docs/DECISIONS.md`.

## T30 · Commit the run log at the end
Kind: agent
Needs: T29
Verify: `timeout 1200 pnpm check`

The run log proves that the run worked through the night, but it stays in the checkout. Commit it when the run ends.

- The last line of the log ("run ended") is written only when `withHeartbeat` returns or throws. So commit the log in `runIn` (`src/cli/run.ts`) after that, and before `ledger.close()`.
- A new function next to `src/report/publish.ts` reads `runLogPath(markdownDir, night)` from the checkout, which is redacted already, and commits it with `reportCommitter`, message `docs: Night Audit run log <night>`. Use `retryRemote`, as `commitMarkdown` does.
- Effect key: `night-<date>:reporter:runlog-<first 12 characters of the SHA-256 of the text>`. A text that was committed is not committed again; a second run in the same night commits the longer log.
- Nights: the one in which this run started, the one in which it ended, and the night of the last heartbeat before this run, read before `withHeartbeat` starts. The last one covers a killed run. Skip a night without a file.
- Only for runs that had `--hours` or audited a commit. A plain `run` with nothing to do commits nothing.
- After a failed run too. A problem here is only a warning in the output: it must not change the exit code or hide the first error.
- Do **not** add `[skip ci]`. The Analyst waits for an analysis of the newest commit on `main`.

Unit tests with `World`: the committed log contains `run ended`; the same text again makes no commit; an idle run without `--hours` makes none; a push that fails leaves exit code 0 and one warning; a failed audit still exits with 1, shows its own error and commits the log; after a kill, the next night's run commits the older log; the following run does not queue the log commit.

Done when these pass. README "What you get in the morning" says that the run log is on `main` too. Add an entry to `docs/DECISIONS.md`: one more commit, CI run and analysis per night.

## T31 · Keep evidence in the ledger
Kind: agent
Needs: T23
Verify: `timeout 1200 pnpm check`

The report will show how each fix came about. Today the Tirion session, CI and gate results are dropped, and a night recorded without them can never show them. No output changes yet.

`src/pipeline/types.ts`, all fields optional so that old ledgers still load:

- `Fix`: `sessions?: string[]`, the Tirion session ids in order, without repeats, for every state (`none`, `ready`, `suspected-bug`, `parked`). The last one is the session that a later ticket resumes. Leave the field out when there is none.
- `PullOutcome`: `checks?: { name: string; state: string }[]` and `gate?: { status; conditions }`.

Where they come from:

- `askTirion` returns `sessionId`, which can be undefined. Collect it in a list on `FixJob`, not on `Meter`: both fixes of a commit share the meter. `fixerStage` adds the list to the outcome.
- `src/pipeline/gatekeeper.ts`: keep the result of the last `readChecks` and of `qualityGate` in `decide`. When CI was not green, the gate was never asked: leave `gate` out, do not write `none`. A suspected bug has neither.

A parked Gatekeeper loses all of this, also for a second pull request that was merged:

- `gatekeeperStage` throws an error that carries `{ pulls }` as `result`. Use `StepFailure` from `src/pipeline/failure.ts` if it exists; otherwise add a small error class with an optional `result`. There must be only one such class.
- `recordStep` passes it to `ledger.park(key, reason, { result })`, together with the cause if that is recorded already.
- `resultOf` still accepts only finished steps, so the pipeline behaves as before.

Unit tests with `World`: a run with a surviving mutant stores `sessions: ["sess_1"]`, the checks and `gate.status: "passed"`; with `gate = "failed"` the parked entry has the pull request with the failed gate; with red CI there is no `gate`; a second attempt in the same session gives one id; an entry without the new fields still makes a report; a token planted in a check name of a parked result is redacted in the report's entries.

Done when these pass, the drill tests pass, and no report snapshot changes. Add a short entry to `docs/DECISIONS.md`.

## T32 · Existing tests are append-only
Kind: agent
Verify: `timeout 1200 pnpm check`

Tirion can loosen old assertions unnoticed. Refuse that.

- New `src/pipeline/test-rules.ts` with pure functions, and a parser in `src/git/diff.ts` that keeps hunk text (`parseRanges` drops it; reuse the `diff-tree -p -U0` options of `diffFiles`). New method `FixCheckout.changedTests(head): Promise<string[]>` compares with the private `#base`, never the previous attempt: Tirion may rewrite tests it added itself. It returns `file: line` problems, lines cut to 120 characters.
- For each `adapter.isTestPath` file that existed in base, refuse:
  - deleted, renamed or binary;
  - a removed line that does not reappear, in order, in the added lines of the same hunk. Equal means same indentation, ignoring trailing spaces and one trailing comma. Exception: the same import with at least the same names, also when split over several lines;
  - added TS text: `.skip`, `.skipIf`, `.runIf`, `.todo`, `.only`, `.fails`, `.failing`, `xit`/`xtest`/`xdescribe`, bare `return;`, `if (false)`, `if (0)`, `/*` without `*/`, `vi.mock`, `jest.mock`, `doMock`, `stubGlobal`;
  - added Python text: `pytest.skip|xfail|importorskip`, `mark.skip|skipif|xfail`, `pytestmark`, `__test__`, bare `return`, `if False`, or a `def test_x` that base already has at that indentation.
- New test files are free, except a new `conftest.py`, Vitest/Jest setup file or `__mocks__` path.
- `attemptKill`: check after `isTestOnlyDiff`, before `checkout.test`; a hit is `stopped` with `Tirion changed existing tests: ...`. An accepted earlier attempt is still delivered. `fixIssues`: check after `outsideOf`; a hit is `parked`.
- After the second mutation run, survivors whose `mutantKey` is not in the Mutator's `survivors` were killed before. More of them than `counts.flakyKills + counts.errors`: `stopped`, `the new tests kill fewer mutants than before`.
- `COMMON_RULES`: in existing test files only add lines, new table cases at the end (pytest ids contain the position).

Tests: a table of allowed and refused changes for both languages; in `test/pipeline/run.test.ts`, a loosened assertion, a SonarQube fix that edits a test line, and a lost kill. The row "removes an old test" now gets the new reason.

Docs: README "Merge policies and guardrails"; remove the loosened-assertion line from "Limits"; correct T14 and add an entry in `docs/DECISIONS.md`.

Done when refused changes park the commit without a pull request, and appended tests still merge.

## T33 · Audit from a given commit
Kind: agent
Verify: `timeout 1200 pnpm check && grep -q -e --since README.md`

The first run in a repository audits only the newest commit of `main`. `nightaudit run --since <sha>` queues every commit **after** the given one, oldest first, so Night Audit can also check a weekend that is already over.

- `src/cli/parser.ts`: add `since` to the options of `run`. `src/cli/run.ts` passes it as optional `since?: string` in `PipelineDeps`. An empty value is a usage error (exit code 2). There is no config key.
- `queueNewCommits` in `src/pipeline/intake.ts`, after `fetchMain`, when `since` is set:
  - Resolve it with `resolveCommit` (short SHAs and tags work). Check that `git merge-base <since> <head>` equals it. Otherwise, or when git fails, throw `<since> is not a commit of <mainBranch>`.
  - List `commitsAfter(git, since, ref)`, which follows first parents. Drop commits that were queued before, then our own merges and report commits, in this order: the check for report commits is slow and `--hours` polls every five minutes.
  - Queue the rest.
- Nothing after `since`: nothing is queued and the run says "nothing merged". Do **not** fall back to auditing the newest commit.
- Without `since`, nothing changes.
- Apply it at every poll. Queued commits are never added twice, so the same command is safe to repeat, also with `--hours`. In an existing ledger, older commits come after newer ones; the next normal run still works.
- After a kill before the first commit was queued, a restart **without** `--since` would audit only the newest commit. README must say: repeat the same command.

Unit tests with a real git repository (`TempFork`, `World`): three merges and an empty ledger, `since` the first: the second and third are audited, in that order; the same command again audits nothing; an existing ledger gets only the missing commits; `since` at the newest commit audits nothing; a commit that is not on `main`, and an unknown one: exit code 1, the message names it, nothing is queued; a report commit and a Night Audit merge in the range are skipped.

Done when these pass. README: "Quick start" and the command table. Add an entry to `docs/DECISIONS.md`.

## T34 · StrykerJS on slow suites
Kind: agent
Verify: `timeout 1200 pnpm check`

StrykerJS runs the whole suite on one worker before it mutates, with a limit of 5 minutes. On this repository that timed out. Run only related tests first, and take the limit from the budget.

- `src/adapters/stryker.ts`: `strykerConfig` gets `related: boolean` and the time limit. Options confirmed in StrykerJS 10.1.1:
  - `vitest: { related }` or `jest: { enableFindRelatedTests: related }`;
  - `allowEmpty: true` when `related` is true;
  - `dryRunTimeoutMinutes: Math.max(5, Math.ceil(timeoutMs / 60_000))`.
- `runStryker`: the first run has `related: true`. When no test imports the mutated files, Stryker with `allowEmpty` exits 0 and writes **no report**. Only then, configure with `related: false` and run once more, with the time that is left of `budget.timeoutMs` (at least 1 ms). This keeps mutants in untested files in the report; correct the comment that gives this as the reason for no filter.
- A run that fails (exit code not 0, timeout) is reported as today, without a second run.
- Both runs use the same trimmed files, so the mutants and `skipped` are the same.

Unit tests with the fake Stryker in `test/adapters/node-repo.ts`; record every run and add a mode that writes no report while the filter is on:
- `used-config.json` has the filter, `allowEmpty` and a limit derived from `timeoutMs` (20 s gives 5, 25 min gives 25); the same for the Jest options by calling `strykerConfig`.
- No report with the filter, one without it: mutants are returned and two runs are recorded.
- No report in both runs: the existing "did not write a report" error.
- `run-error`: one run only.

Extend `test/adapters/typescript.live.test.ts` with a file that no test imports. The operator runs it with `NIGHTAUDIT_LIVE=1`; do not run it here.

Docs: correct the related-tests line under T09 in `docs/DECISIONS.md` and add a T34 entry (tests that reach code only through a child process or lazy import may not be run). Mention related tests in README "Limits".

Done when a file with related tests needs one Stryker run, an untested file still yields its mutants, and no run uses the fixed 5-minute limit when the budget is larger.

## T35 · Recognise Tirion-built commits
Kind: agent
Verify: `timeout 1200 pnpm check`

Commits that Tirion builds through `autobuild.sh` are reported as human-written: they have no co-author trailer, only a line in the message body. Recognise that line, and prepare this repository for auditing itself.

- `src/git/history.ts`: add `%b` to `LOG_FORMAT` and raise `LOG_FIELDS`. Fields are separated by NUL, so a body of several lines is safe. Check `readCommit` with more than one commit, as in a merge.
- A commit counts as agent-written when a body line matches `^Implemented by Tirion \(headless\)`, anchored to the start of a line. `parseLog` adds the co-author `{ name: "Tirion", email: "" }`, which `AGENT_NAMES` in `src/git/authorship.ts` accepts, unless a trailer has it already.
- `nightaudit.yml` of this repository: `minutesPerCommit: 60`, `mutantsPerCommit: 30`. One mutation run of a central file takes about 6 minutes here, and the Fixer repeats it after each attempt.
- `AGENTS.md`, under "How work arrives": one sentence that these ticket rules, including `docs/BLOCKERS.md`, apply only to work started by `autobuild.sh`. Any other job, such as a nightly Night Audit fix, follows its own prompt and changes only the files named there.
- Do not edit `autobuild.sh`: it is running while this ticket is built.

README: a short section "Auditing this repository":
- Use a second clone with its own `.nightaudit/` and start the CLI from that clone. A run writes reports into its checkout, which would block `autobuild.sh` or end up in a ticket's pull request.
- Never run it while `autobuild.sh` works: both load the machine and cause test timeouts.
- Commands: clone, `pnpm install --frozen-lockfile --registry=https://registry.npmjs.org/`, then `node src/cli/index.ts run --hours 7`. If `run --since` exists, show it with the last commit before the work to audit.

Also correct the "Agent-written" line in "Limits" and add a `docs/DECISIONS.md` entry.

Unit tests (temporary git repositories): the autobuild body gives `agentAuthored` true; the phrase in the middle of a line gives false; a merge of such a commit gives true. `parseConfig` accepts the repository's `nightaudit.yml`.

Done when `readCommit` on a commit with the autobuild message says that an agent wrote it, and the README section is there.

## T36 · Preview the replay supply
Kind: agent
Verify: `timeout 1200 pnpm check && grep -q -e --plan README.md`

Before a long replay, the operator must know how many upstream commits are left, which of them change audited code, and which will conflict. `nightaudit replay --plan` shows this and changes nothing.

- New `src/replay/plan.ts`: `planReplay(options): Promise<ReplayPlan>` with one row per remaining commit: upstream SHA, subject, number of changed files in scope, number of changed lines in them, and `pick: "clean"` or the reason why it will be skipped. Also the numbers already applied and skipped.
- Share the code that finds the source and lists commits with `upstreamCommits` in `src/replay/replay.ts`, but without `saveSource`, which writes to the ledger.
- Read `.nightaudit/replay.jsonl` with `readLedger`, which takes no lock and creates no file, so it works during a replay. `resolveSource` then needs to accept a `LedgerView`.
- Scope: move the glob test of `intakeStage` (`posix.matchesGlob` over `scope.include`) to a shared function and use it in both places. Deleted files do not count.
- Picks: fetch `main` and upstream, then pick the remaining commits one after the other with `cherryPick`, because each depends on those before it. Work in a detached worktree (`git worktree add --detach`) in a temporary directory, starting at `origin`'s `main`. After a skipped commit, run `git cherry-pick --abort` there; it also works for an empty pick. Remove the worktree in `finally`. Do not use `withWorktree`: it leaves a branch.
- CLI: `--plan` is a flag. `--upstream`, `--from` and `--interval` work with it; `--once` or `--count` is a usage error. Print a table, then: remaining, with code in scope, will be skipped, and how long the clean ones last at the interval (default `20m`).

Unit tests on `TempFork`: a commit in `src/`, a docs commit and a conflicting one give the right rows; a later commit that builds on an earlier one is clean; after `replay --once`, that commit is no longer listed; the refs on `origin`, the bytes of the ledger, the branches and `git worktree list` are the same before and after, also when a pick throws; without any ledger file, none is created.

Done when these pass. README: "Replay mode disclosure". Add an entry to `docs/DECISIONS.md`.

## T37 · Claude plan as an Omega model
Kind: agent
Needs: T21
Verify: `timeout 1200 pnpm check`

Later Omega agents run on a Claude plan through the `claude` command. Build the model, the way to ask it, and the config.

- Config section `agents`: `model` (`none` | `claude-plan`, default `none`), `claudeModel` (`sonnet`), `timeoutSec` (120, one call), `maxCallsPerCommit` (12), `review` (true), `remember` (true). Update `schema.ts` with `ROOT_KEYS`, `init/templates.ts` and the README table; mark the last three "not used yet".
- `findClaude()` in `src/git/executable.ts`, like `findTirion`.
- `src/agents/claude-model.ts`: `claudeModel(options): ModelProvider` with `supports: ["text"]`. Start claude as `spawnTirion` does, with `CommandSubagentRunner`, `request.signal`, and cwd in `withTempDir`, never the repository. Pass only `LANG`; Omega adds PATH, HOME and TMPDIR. An API key would be billed.
- Arguments: `-p --output-format json --model <m> --tools "" --strict-mcp-config --setting-sources "" --disable-slash-commands --no-session-persistence --permission-prompts none --effort low --system-prompt <system messages>`, plus `--json-schema <responseFormat.schema>` if set. Never `--bare`: it ignores the plan login. Other messages go to stdin as JSON lines.
- A request with a non-empty `request.tools` fails with a clear error for now; T40 adds tool calls.
- Stdout is one JSON object: content is `structured_output` as JSON, else `result`. Input tokens are `input_tokens + cache_creation_input_tokens + cache_read_input_tokens`. Fail on exit code, bad JSON, `is_error`, `subtype` other than `success`, or a missing `structured_output`. Errors hold `subtype`, `api_error_status` and 300 redacted characters of stderr only.
- `src/agents/run-agent.ts`, exactly:

```ts
type AgentUse = { name: string; source: "model" | "rules"; calls: number; tokens: number; reason?: string };
type AgentAnswer<T> = { source: "model"; value: T; use: AgentUse } | { source: "rules"; use: AgentUse };
interface AgentJob<T> { name: string; commit: string; instructions: string; input: string; schema: JsonObject;
  parse: (value: JsonValue) => T; tools?: ToolDefinition[]; maxTurns?: number; timeoutMs?: number }
interface TextJob { name: string; commit: string; prompt: string; timeoutMs?: number }
interface AgentRunner { ask<T>(job: AgentJob<T>): Promise<AgentAnswer<T>>; askText(job: TextJob): Promise<AgentAnswer<string>> }
function createAgents(options): AgentRunner | undefined; // undefined for model none
function askAgent<T>(agents: AgentRunner | undefined, job: AgentJob<T>): Promise<AgentAnswer<T>>;
```

- `ask` uses `createOmega({ providers, agents: [agent({ name, model, instructions, tools, output: { schema, parse } })], maxTurns, trace, autoTracing: false, approveTool: refuseApproval }).runJson(input, { maxRepairs: 1, signal })`; `askText` uses `.run`. Always pass `tools`, even `[]`. Name the agent `<name>-<short sha>`. `maxTurns` defaults to 1, `timeoutMs` to 5 minutes. Count calls and tokens in the provider.
- Every failure gives `rules` with a reason; nothing throws. A busy provider (the pattern of `isProviderBusy`, in `src/pipeline/failure.ts` or, without that file, `ask-tirion.ts`; export it) gets one more try after 60 s on the injected `Clock`.
- `PipelineDeps.agents?: AgentRunner`, built in `runIn`, replaceable through `RunOverrides.services`. `AnalystResult` and `FixerResult` get `agents?: AgentUse[]`.
- README "AI tools used": the product can call Claude. AGENTS.md layout: `src/agents/`. Entry in `docs/DECISIONS.md`.

Unit tests with a fake `claude` executable in the style of `test/tirion/fake-tirion.ts`: exact arguments; no secret in its environment; cwd; each failure; busy then success; config errors.

Also write `test/e2e/claude.live.test.ts` (one `ask` with the real `claude`) and add its command to `docs/ACCEPTANCE.md`. The operator runs it; do not run it here.

Done when the unit tests pass and a config without `agents` starts nothing.

## T38 · Reset script for the demo forks
Kind: agent
Needs: T37
Verify: `timeout 1200 pnpm check && test -x scripts/reset-forks.sh && grep -q reset-forks docs/FORKS.md`

Replay needs a `main` that starts far back. Write `scripts/reset-forks.sh`. It force-pushes, so **only the operator runs it: do not run it here**, not even with `--dry-run`.

`scripts/reset-forks.sh --yes|--dry-run [--only ufo|humanize]`. Without `--yes`, it exits non-zero. `--dry-run` prints the actions. Bases (variables for tests): ufo `f2857c73037af061718a777f521533432ac52504`, humanize `471cd9b3492318ef639973d29ba929ca458068db`.

Move shared functions of `setup-forks.sh` to `scripts/forks-lib.sh`; its test must still pass. Split `commit_setup`, which starts at `origin/main` and pushes. Bash 3.2, no GNU-only options.

Per fork, in this order:

1. Check that GitHub names the right parent. Stop if tracked files in the clone have changes, or if `acquireLock` (`src/ledger/lock.ts`) fails for `.nightaudit/ledger.jsonl` or `replay.jsonl`. Skip the lock of a file that does not exist: `acquireLock` creates files and fails without the directory.
2. New state: branch `nightaudit-base` on the fork if it exists (its parent must be the base), so retakes get the same commit. Otherwise base plus setup commit, with `agents.model: claude-plan` in `nightaudit.yml` (`init` writes `none`); push it as `nightaudit-base`.
3. If `main` differs, push the old one as `archive-<date>-<short sha>`.
4. Close open pull requests from `nightaudit/*` and delete those branches.
5. Disable every active workflow except `.github/workflows/nightaudit.yml`, by id (`gh workflow list --all --json id,path,state`). Repeat after step 6: old commits can bring other workflows.
6. Push to `main` with `--force-with-lease=main:<sha just read>`.
7. Move `reports/` and `.nightaudit/`, except `tools/`, to `.nightaudit-archive/<timestamp>/`. Then `git worktree prune` and delete local `nightaudit/*` branches. Check out the new `main` (`checkout -B main origin/main`): `run` reads `nightaudit.yml` from the checkout, and a retake would keep the old one. Add `.nightaudit/`, `.nightaudit-archive/` and `reports/` to `.git/info/exclude` once.
8. Wait for CI, then for an entry in `project_analyses/search` whose `revision` is the new head. `project_branches/list` can name an older commit.
9. Print the next commands: `run` first, then `replay --upstream upstream/main --from <base>`.

Tests as in `test/scripts/setup-forks.test.ts`: extra commits on `main` are archived and gone; a second run changes no ref; wrong parent and held lock stop it; only our workflow stays enabled; the ledger is archived; `--dry-run` changes nothing; no token in the calls.

Done when `docs/FORKS.md` and `docs/DECISIONS.md` describe it.

## T39 · SonarQube MCP client and spike script
Kind: agent
Verify: `timeout 1200 pnpm check && grep -q 'sonar-mcp' docs/SPIKES.md`

SonarQube Cloud hosts an MCP server with coverage, duplication and rule texts that our Web API client does not read. This ticket adds the client and a script with which the operator finds out whether it works.

- New `src/sonar/mcp.ts`: `type SonarMcp = Pick<McpHttpClient, "listTools" | "callTool" | "close">` and `sonarMcpClient({ token, organization, timeoutMs?, fetch? }): SonarMcp`. It returns `new McpHttpClient({...})` from `@future-agi/omega-core` with:
  - `url: "https://api.sonarcloud.io/mcp"` and `authToken: token`, which is sent as `Authorization: Bearer`;
  - `headers`: `SONARQUBE_ORG`, `SONARQUBE_READ_ONLY: "true"`, `SONARQUBE_TOOLSETS: "issues,coverage,duplications,measures,quality-gates,rules"`; list these three names in `nonSecretHeaders`;
  - `requestTimeoutMs`, default 30 seconds.
- Methods: `listTools(): Promise<McpTool[]>`, `callTool(name, args, { signal })` with the result `{ content?: [{ type: "text", text }], structuredContent?, isError? }`, and `close()`.
- New `scripts/spike-sonar-mcp.ts`, started with `pnpm spike:sonar-mcp --organization <key> --project <key>`. It reads `SONAR_TOKEN` from the environment and says so when it is missing. It prints the tool names, then calls those of these that exist: `search_sonar_issues_in_projects` `{ projectKeys: [key], pageSize: 1 }`, `show_rule` `{ key: "typescript:S1854" }` and, with `--file <path>`, `get_file_coverage_details` and `get_duplications`, both with `{ key: "<project>:<path>" }`. For each it prints whether `structuredContent` is there, its top-level keys, and 500 characters of the text. Replace the token, organization and project key in all output. The last line is `sonar-mcp: PASS` or `sonar-mcp: FAIL - <reason>`; the script always closes the client.
- `docs/SPIKES.md`: a section for this spike like the other two (command, pass condition) and a result line `sonar-mcp: not run yet`. Sonar asks for a user token.
- Short entry in `docs/DECISIONS.md`: Omega's `importMcpTools` is not used, because it makes every tool of this server need an approval, which nobody gives at night.

Unit tests with a fake `fetch`: the exact URL, the three headers and the bearer token; a tool list and a call are parsed; a 401 rejects with an error that does not contain the token.

Done when the tests pass. Do not run the script: it needs a token that you do not have, and the operator runs it.

## T40 · Analyst brief module
Kind: agent
Needs: T37, T39
Verify: `timeout 1200 pnpm check`

The Analyst should give Tirion a short brief: which issue first, and where tests are missing. Build that agent as a module; the pipeline does not call it yet.

- `src/agents/claude-model.ts`: support `request.tools`, which T37 refuses. Describe the tools in the system prompt and ask for the schema `{action: "call_tool"|"answer", tool, argumentsJson, answer}`. `call_tool` becomes one `toolCalls` entry `{id, name, arguments}`; `answer` is the content. Unknown tool names or bad JSON are errors.
- New `src/agents/sonar-tools.ts`: wraps read-only MCP tools as Omega tools with `tool({ name, description, inputSchema, annotations: { readOnly: true, approval: { mode: "never" } }, execute })`. The agent gives only a rule or a path.
  - `sonar_rule(rule)` calls `show_rule { key }`; only rules of the given issues.
  - `sonar_coverage(path)` calls `get_file_coverage_details { key: "<project>:<path>", branch, from, to }`.
  - `sonar_duplication(path)` calls `get_duplications { key: "<project>:<path>", branch }`.
  - `sonar_security()` calls `search_sonar_issues_in_projects { projectKeys, branch, impactSoftwareQualities: ["SECURITY"], pageSize: 20 }`.
  - Paths must be in `files`; others give an error and send no request. Pass results on as text, whatever their shape, cut to 8 KB. The names are unconfirmed: call `listTools()` first and leave out what the server lacks.
- New `src/agents/analyst-brief.ts`: `writeBrief({ agents, openMcp, commit, projectKey, branch, issues, files }): Promise<AnalystBrief>` with `openMcp?: () => SonarMcp`. `AnalystBrief` is a type alias: `{ use: AgentUse, summary, priorities: { issueKey, why, approach }[], testGaps: { path, lines: { start, end }, why }[], duplication: { path, note }[] }`.
- It uses `askAgent` with `name: "analyst"`, `maxTurns: 5` and `timeoutMs` of 5 minutes. Issues and paths go into `input` as JSON, marked as data.
- `checkBrief` in code: drop unknown or repeated issue keys, paths outside `files` and gaps outside the changed ranges; cut `summary` and `approach` to 300 characters, `why` and `note` to 200; append issues that the agent left out with empty texts.
- No `openMcp`, an error while connecting or listing, or no known tool: ask the agent anyway, with no tools and `maxTurns: 1`, from the issues and paths alone. Then code empties `testGaps` and `duplication`, because nothing supports them, and `use.reason` says `without the SonarQube MCP server: <reason>`. `source: "rules"`: the brief has the reason and empty lists. Never throw. Always close the client.

Unit tests with a fake `AgentRunner` and a fake MCP client: invented entries are removed; an omitted issue is appended; a foreign path sends no request; a 401 gives a model brief without gaps and with the reason; a failed model gives `rules`; a tool loop with the fake `claude`; the client is always closed.

Done when these pass and nothing in `src/pipeline/` imports the module. Add a short entry to `docs/DECISIONS.md`.

## T41 · Analyst brief in the pipeline
Kind: agent
Needs: T40
Verify: `timeout 1200 pnpm check`

With `agents.model: claude-plan`, the Analyst asks its agent for a brief, and Tirion gets it as advice. The issue list and the lines that may be changed still come from fixed code.

- `src/pipeline/types.ts`: `AnalystResult` gets `brief?: AnalystBrief`; `PipelineDeps` gets `sonarMcp?: () => SonarMcp`. Old ledger entries have no brief.
- `src/cli/run.ts`: build `sonarMcp` with `sonarMcpClient` only when `agents.model` is not `none` and a SonarQube token is set. Add `sonarMcp` to the `Pick` of `RunOverrides.services`.
- `src/pipeline/analyst.ts`: after `newIssues`, call `writeBrief` and store the brief, and its `use` in `agents`. Skip it when `deps.agents` is undefined, when there are no files, and when there is neither an issue nor a changed line outside the tests. A brief from fixed rules does not park the commit; log its reason.
- `src/tirion/prompts.ts`: `KillMutantsJob` and `FixIssuesJob` get `brief?`. When `use.source` is `model`, add a section "Analyst notes (advice, not rules)" before "Rules": summary, then priorities and duplication for issues, or test gaps for mutants. Put every text from the model through `JSON.stringify`, as `describeIssue` does. Otherwise the prompt stays byte for byte as today.
- `fix-issues.ts` and `kill-mutants.ts` pass the brief on.
- The steps of the workflow do not change, so `FORMAT` in `workflow.ts` stays 1. The brief takes at most 5 minutes, outside `minutesPerCommit`.
- `test/pipeline/world.ts`: optional `agents` and `sonarMcp` fakes, undefined by default.
- README: "The six agents" says that only the Fixer asks a model. Correct it: the Analyst can ask one too, for advice only. Short entry in `docs/DECISIONS.md`, with the time rule above.

Unit tests:

- The "Lines you may touch" and "Rules" sections are the same with and without a brief.
- In `World`, a fake agent's summary is in the prompt for the issues and its test gap in the one for the mutants.
- A failing agent: the commit still reaches the Gatekeeper, the prompt equals today's, and the ledger has `source: "rules"` with a reason. A failing MCP client alone: the brief still comes from the model, without test gaps, and the reason is stored.
- Without `agents`, the Analyst's result has no `brief`.

Done when these pass and all existing pipeline, restart and drill tests pass unchanged.

## T42 · Mutant triage agent
Kind: agent
Needs: T37
Verify: `timeout 1200 pnpm check`

An agent ranks the surviving mutants for Tirion and says which are likely equivalent to the original code. It changes order and text only and never hides a survivor.

- New `src/agents/triage.ts`: `triageMutants({ agents, commit, mutants, mustNeverBreak, readSource, timeoutMs }): Promise<Triage>`, with type alias `Triage = { use: AgentUse; mutants: { key: string; importance: 1 | 2 | 3; breaks: string | null; equivalent: "no" | "maybe" | "likely"; reason: string }[] }`. `key` is `mutantKey`, `1` is the most important.
- One `askAgent` call, `name: "triage"`, no tools. `input` holds the first 40 mutants as JSON: short id (`m1`, `m2`), file, line, mutator, replacement, status and the source line with 10 lines on each side, and `mustNeverBreak`. Mark it as data. A `Mutant` has no original code: read it with `deps.git.run(["show", `${base}:${file}`])` (`base` from Intake).
- `checkTriage`: drop unknown and repeated ids; a missing id gets importance 2 and `no`; `breaks` must equal a configured text, else null; cut `reason` to 200 characters.
- `src/pipeline/fixer.ts`: call it before the `mutator` fix, inside `meter.time()`, with the smaller of 5 minutes and the remaining time. Skip it when `deps.agents` is undefined, fewer than 5 minutes are left, or there is one survivor and `mustNeverBreak` is empty. Store `triage?: Triage` in `FixerResult` and add its `use` to `agents`.
- `src/pipeline/kill-mutants.ts`: sort the targets by `breaks` set, importance, `no-coverage` before `survived`, file, line. Tirion still gets one job. A `likely` mutant gets `min(1, maxAttemptsPerMutant)` attempts.
- `src/tirion/prompts.ts`: with a triage from the model, say "most important first" and add `may break: "<text>"` to a mutant that has one. Otherwise order and prompt stay as today, byte for byte.
- README: "The six agents" and the row of `budgets.maxAttemptsPerMutant`. Short entry in `docs/DECISIONS.md`.

Unit tests with a fake `AgentRunner`: all mutants `likely` still start Tirion once; with a limit of 2, a `likely` one is tried once and the others twice; invented ids and `breaks` are ignored; the order in the prompt; a failing agent leaves the prompt unchanged.

Done when these pass and the pipeline tests without agents pass unchanged.

## T43 · One trace per night
Kind: agent
Needs: T37
Verify: `timeout 1200 pnpm check`

All Omega events of a night, from the workflow and from the agents, go into one local file, and to Future AGI when its keys are set.

- `src/trace.ts`: add `openTrace(dir: string, night: string, env: Env, log: (line: string) => void, flush = closeFutureAgiTracing): { sink: TraceSink; close: () => Promise<void> }`.
  - The local part is `new FileTraceSink(join(dir, ".nightaudit/traces", `${night}.json`))` from `@future-agi/omega-core`. It continues an existing file, also after a kill.
  - Its `record` can reject: wrap it, log the first error and drop the rest. Tracing must never fail an audit.
  - Give the wrapped sink to `traceSink(env, local)`, so Future AGI is still added only from `env`.
  - `close()` waits for the pending writes and for `flush()`, 10 seconds at most. It logs problems and never rejects.
- `src/cli/run.ts`: in `runIn`, open the trace with `nightOf` of the start time, pass the sink as `deps.trace` and to `createAgents`, and call `close()` in a `finally` around the audit and the report. The exit code does not change.
- `autoTracing: false` stays everywhere. Otherwise Omega attaches Future AGI a second time from `process.env`.
- An agent run inside a stage has its own `traceId` in the same file. Its name in `run.started` contains the short commit SHA. Do not try to nest them.
- Omega's events do not contain prompts, answers or tool arguments. Do not set `OMEGA_FI_CAPTURE_CONTENT`. Never commit the file.
- README, new short section "Traces": where the file is; that `FI_API_KEY` and `FI_SECRET_KEY` in `~/.nightaudit.env` also send the events to Future AGI; `FI_PROJECT_NAME=night-audit` names the project. Short entry in `docs/DECISIONS.md`.

Unit tests, without network:

- A `World` run writes a file with `workflow.step.finished` for each stage.
- `createAgents` with the fake `claude` and this sink adds `model.responded` to the same file.
- A second run in the same night keeps the earlier events.
- A damaged trace file (`{`) gives exit code 0 and one log line.
- `close()` returns in time although the flush hangs (pass a fake `flush`).

Done when these pass and one night has one trace file, also after a restart.

## T44 · Model-call budget and Omega line in the report
Kind: agent
Needs: T43
Verify: `timeout 1200 pnpm check`

The agents share the Claude plan with Tirion, so a commit needs a hard limit on model calls. The report should show what they used.

- Enforce `agents.maxCallsPerCommit` (default 12, already in the config) in `createAgents`. Count each start of `claude` by `job.commit`, including repairs and the second try after a busy answer. When the limit is reached, do not start `claude`: the job ends with `source: "rules"` and the reason `the limit of 12 model calls for this commit is reached`. The count is in memory, so it starts again after a kill; say so in `docs/DECISIONS.md`.
- A job with `maxTurns` 3 can cause 5 calls or more, so the limit belongs in the model provider, not around `ask`.
- Also pass `spendBudget: { mode: "warn", maxRunTokens: 100_000 }` to `createOmega`. Mode `block` would refuse every call, because `claude` cannot cap its output.
- `src/report/build.ts`: `NightReport` gets `agents: { runs: number; calls: number; tokens: number; rules: number }`, summed over `agents?: AgentUse[]` in the Analyst's and the Fixer's results. `rules` counts the runs that ended with fixed rules. Build it from the ledger only, not from the trace. Old entries have no `agents`.
- `src/report/content.ts`: a fact `Omega` with a value such as `3 agent runs, 7 model calls, 41k tokens, 2 used fixed rules`. Leave it out when `runs` is 0. It appears in Markdown and HTML.
- `src/heartbeat/run-log.ts`: the same line in the run log, made by the same function.
- Show no price: the amount that `claude` reports is only a list price.
- README: remove "not used yet" from `agents.maxCallsPerCommit` and explain the line under "What you get in the morning".

Unit tests:

- With a limit of 12, the 13th call of one commit starts no process; another commit can still call.
- Exact text for a fixed ledger with model runs and fixed-rule runs, in the report and in the run log.
- A ledger without `agents` gives the old snapshots unchanged.

Done when these pass and one new snapshot shows the Omega line.

## T45 · Shared fix checks and resumable sessions
Kind: agent
Needs: T31, T32
Verify: `timeout 1200 pnpm check`

Later tickets let Tirion correct its own fix. They need the checks that follow a Tirion run as functions, and a way to continue an earlier session. Nothing visible changes.

- New `src/pipeline/fix-checks.ts`, with the code moved out of `kill-mutants.ts` and `fix-issues.ts`:
  - `checkNewTests(job: FixJob, head: string)`: test paths only, append-only rule, no lost test, failing tests, then the second mutation run with its comparison. It returns tested (with survivors), suspected bug (with failures) or stopped (with a reason), as `Attempt` does today.
  - `checkIssueFix(job: FixJob, head: string)`: `outsideOf`, append-only rule, no lost or failing test. It returns ok or a reason.
  - `checkReadyFix(job, fix, head): Promise<{ ok: true; survivors: Mutant[] } | { ok: false; reason: string }>` for a changed version of a `ready` fix, by `source`. `survivors` are the mutants that are still alive, empty for `analyst`. For `mutator`, every mutant in `fix.killed` must still be killed (compare with `mutantKey`), and a suspected bug is not ok.
- Keep the order, the texts of all reasons, and any `StepFailure` that is thrown.
- `TirionJob` in `src/pipeline/ask-tirion.ts` gets `resumeSessionId?: string`, used for the first start. If that run is parked with reason `not-found` (exit code 3: unknown session), start once more without a session. A prompt must therefore be complete on its own.
- `buildArgs` in `src/tirion/run.ts`: whenever there is a session, pass `--resume <id> --folder-gone here --force-cross-workspace`. Without them, Tirion 0.5.0 exits 1 when the worktree was deleted or is another one. With both it works in each case, but may answer with a **new** session id.
- Fixes store `sessions?: string[]`; the last one is the session to continue. The id returned last must be stored last, also if it is a repeat.

Unit tests:
- All existing tests in `test/pipeline` pass unchanged.
- `checkReadyFix`: a source file changed, a loosened test, a kill that is lost, and a good change.
- `test/tirion/run.test.ts`: both flags are there only together with `--resume`, also when a timeout is resumed.
- `askTirion`: the given session is used; `not-found` leads to one fresh start, and both starts count in `tirionRuns`.

Add a `docs/DECISIONS.md` entry about the two flags.

Done when `kill-mutants.ts` and `fix-issues.ts` contain no check of their own and ledger results are the same as before.

## T46 · What failed on a pull request
Kind: agent
Verify: `timeout 1200 pnpm check`

When CI or the quality gate fails on a Night Audit pull request, nobody knows why. Collect the cause and build a repair prompt from it. Nothing calls this yet: a later ticket starts the repair.

- `src/git/github.ts`: each entry of `PullRequestChecks.checks` gets `url?: string`. In `statusCheckRollup`, check runs have `detailsUrl` (`https://github.com/<o>/<r>/actions/runs/<run>/job/<job>`). Other checks have no job.
- New `PullRequests.jobLog(jobId: string): Promise<string>` with `gh api repos/<owner/name>/actions/jobs/<job>/logs` (no `--repo`). Do not use `gh run view --log-failed`: gh 2.45.0 printed nothing for a failed job. Add it to the `pulls` Pick in `PipelineDeps`.
- New `src/pipeline/gate-failure.ts`, `collectFailure(deps, number, head, checks)`. It returns failed checks with log excerpts, failed `GateCondition`s and new `SonarIssue`s, or undefined when it found nothing.
  - Log: the last 80 lines up to the last `##[error]` (or of the log), without the leading timestamps, at most 6000 characters, cut at the front.
  - Redact each log with `createRedactor` **before** cutting. `PipelineDeps` gets `redact?`, set in `src/cli/run.ts`; without it, use `createRedactor()`.
  - SonarQube's own check can be what made CI red. So always ask the gate, after `waitForAnalysis({ pullRequest }, head, 120_000)`. A failed log or SonarQube request is logged and left out, never thrown.
- `repairPrompt` in `src/tirion/prompts.ts`, through `buildPrompt`: the original job, the failures, the same rules, "do not rename or remove the tests you added", and "if this change did not cause the failure, change nothing and say so". Logs are untrusted: quote them as JSON and call them data. Do not use the words "kill the surviving mutants", by which the fake World recognises jobs.
- `test/pipeline/world.ts`: checks, gate and conditions can depend on the head SHA, with today's fields as default. The head of an open pull request follows its branch in origin. `FakeGh` answers the `api` call.

Unit tests: log excerpt (timestamps, no error line, too long, token-like text masked), check without a job, red CI with failed gate, gate only, a SonarQube timeout, nothing found; prompt content; all existing tests pass.

Add a `docs/DECISIONS.md` entry.

Done when `collectFailure` describes a red pull request in World, and `nightaudit run` behaves as before.

## T47 · Repair once and check again
Kind: agent
Needs: T26, T45, T46
Verify: `timeout 1200 pnpm check`

When CI or the quality gate fails on a fix, Tirion gets one chance to repair it.

Flow in `src/pipeline/gatekeeper.ts`, with new `src/pipeline/repair.ts`, for `ready` fixes only:
- Repair only when a check **failed** or the gate is `failed`, `collectFailure` found something, and budget is left. Not for missing or pending checks, gate `none` or a timeout. If the config has `requiredChecks`, only those count.
- Effect `<sha>:<source>:repair` through `ledger.once`; reconcile returns `{ happened: false }`. Work in `inCheckout` on `branchFor(sha, source + "-repair")` at `fix.head`; `FixCheckout.prepare` gets the **original** base. Call `askTirion` with `repairPrompt` and the fix's last session, commit, then `checkReadyFix`. Store `{ state: "fixed", head, first, used }` or `{ state: "refused", reason, first, used }`; `first` is the first failure. Other errors become `refused`, but machine failures (`src/pipeline/failure.ts`: a `StepFailure`, or a parked run for which `classifyTirion` gives a failure), also a plan limit, must be thrown as `StepFailure`, or a retry could never repair.
- Then effect `<sha>:<source>:push-repair`: `pushCommit` to `fix.branch` like `pushFix`, never forced.
- Decide again on the new head and merge with it. `checks` and `gate` in `PullOutcome` are then those of the new head. Never repair twice.
- After a restart, look at the repair effect **first**. When it is done, do not wait for checks on the old head: GitHub shows the new one, and that wait lasts 30 minutes.
- Refused or still red: park with `first` plus `(one repair was tried: ...)`.
- The `Meter` starts from the Fixer's `used`, for a second repair from the first one's. `buildReport` takes the last of these totals; they are cumulative. `PullOutcome` gets `repair?: string`, shown in the report.
- Config `repair: true` (root key): `schema.ts`, `init/templates.ts`, README table.

Unit tests (World; fakes decide from file text, as a killed process starts with a new World):
- gate red then green, CI red then green: one more Tirion call with the session, one pull request, one merge of the new head;
- still red; source changed; kill lost; no budget; `repair: false`;
- kills at the repair call, after it, after its push and at the merge: one pull request, one merge, no 30-minute wait.

Docs: README "Merge policies and guardrails", `docs/DECISIONS.md`.

Done when a red pull request is repaired at most once and never merges without green checks.

## T48 · Reviewer module
Kind: agent
Needs: T37
Verify: `timeout 1200 pnpm check`

A second agent should look at Tirion's work before a pull request is opened. This ticket builds only the module. It only advises: it never blocks a merge or relaxes a rule.

- New `src/review/reviewer.ts`. Add `src/review/` to the layout in `AGENTS.md`.

```ts
type ReviewState = "approved" | "objected" | "unsure" | "unavailable";
type Review = { state: ReviewState; reason: string; rounds: number; use: AgentUse };
interface ReviewInput { commit: string; task: string; claim: string; diff: string; evidence: string }
interface Reviewer { review(input: ReviewInput): Promise<Review> }
function createReviewer(agents: Pick<AgentRunner, "askText">): Reviewer;
```

- `Review` must stay a type alias for the ledger. `rounds` is 1 here. `task` is the prompt that Tirion got, `claim` its final text, `evidence` what our own checks found.
- It uses Omega's skeptic, exported by `@future-agi/omega-core`: `createModelAdversarialVerifier({ generate: (prompt: string) => Promise<string> })`, then `verify({ task, claimedSolution, evidence, turnEvidence: { workspaceDiff } })`. With `workspaceDiff`, Omega also looks for weakened tests.
- `generate` calls `askText` with `name: "reviewer"` and a time limit of 3 minutes, and throws when the answer has `source: "rules"`. Ask for the flaw on one line: Omega reads only the first.
- Cut the diff to 30,000 characters and say so in its last line.
- Map the result in this order:
  1. `verificationUnavailable` is set: `unavailable`, with the reason from `use`. Trap: `accept` is `true` here, so never read `accept`.
  2. `verdict` is `likely_correct`: `approved`.
  3. `likely_wrong` with a real `refutation`: `objected`, reason cut to 500 characters.
  4. Everything else: `unsure`. This includes `likely_wrong` with Omega's stock text `The independent verifier could not confirm the task is fully and verifiably solved.`.
- `review` never throws: an error is `unavailable`.
- Short entry in `docs/DECISIONS.md`: the order above; the reviewer may be the same model as Tirion, so it is no proof.

Unit tests with a fake `askText`: `VERDICT: CORRECT`; `VERDICT: WRONG` with and without `FLAW: <text>`; `VERDICT: UNCERTAIN`; text without a verdict; an empty answer; `source: "rules"`; a thrown error; a diff over the limit.

Done when all these give the state above and nothing in `src/pipeline/` imports the module.

## T49 · Reviewer objections on the pull request and in the report
Kind: agent
Needs: T48
Verify: `timeout 1200 pnpm check`

A second agent reads each finished fix. It only **advises**: it never blocks a merge and never relaxes a rule. What it says is shown on the pull request and in the report.

- `createReviewer` in `src/review/reviewer.ts` gives a `Review`: state (`approved`, `objected`, `unsure`, `unavailable`), reason, rounds and `use`.
- `PipelineDeps` gets `reviewer?`. It is undefined by default, so the drill, World and all existing tests call no model. `src/cli/run.ts` creates it from `agents` when there are any and `agents.review` is true; `RunOverrides.services` can replace it.
- New `src/pipeline/review-fix.ts`, called in the Fixer while the worktree is open, after all code checks passed and only for a `ready` fix. Input: the prompt and final text (untrusted) of the Tirion run whose work was accepted last, the diff from base to head, and facts written by Night Audit: paths changed, tests passed, none lost, mutants killed. Without these facts the reviewer objects that proof is missing.
- The time counts in the `Meter`. Without minutes left, or after any error, the state is unavailable and the fix goes on.
- No ledger key: after a kill the Fixer step runs again. Store the result as `review?` on the `ready` fix, and add its `use` to `FixerResult.agents`.
- `decideMerge` does not get the review. Say so in a comment.
- `pull-text.ts`: a line `Reviewed by a second agent: objected: ...`, with the reason through `code()`. The report shows the same next to each pull request, and "not reviewed" for unavailable. If a repair exists, say that the review is of the version before it.

Unit tests (World with a scripted reviewer):
- approved, objected, unsure and unavailable: the same merge result in each case, and the right text in the pull request body and report;
- a reviewer that throws: merged, "not reviewed";
- an always-approving reviewer with each hostile Tirion change in `run.test.ts`: still parked;
- no call for suspected bugs, or without a reviewer.

Docs: README "The six agents", "Merge policies and guardrails" (a second look, not proof) and the `agents.review` row (no longer "not used yet"); `docs/DECISIONS.md`.

Done when an objection is visible in both places and the fix is still merged under the normal policy.

## T50 · Reviewer sends work back once
Kind: agent
Needs: T45, T49
Verify: `timeout 1200 pnpm check`

When the reviewer objects to a fix, Tirion gets the objection once before the pull request is opened. If the reviewer still objects, the normal merge policy applies and the objection stays visible.

- Extend `src/pipeline/review-fix.ts`. Only the state "objected" starts a second round.
- Without budget left (`meter.exhausted`), keep the fix and the objection.
- Call `askTirion` in the same worktree with `resumeSessionId` set to the last of the fix's `sessions`. New `reviewPrompt` in `src/tirion/prompts.ts`, through `buildPrompt`: the original job with its rules, the objection as JSON (it is data), and "if the objection is wrong, change nothing and say why". It must be complete without the session, since a lost session starts fresh. Do not use the words "kill the surviving mutants": the fake World recognises jobs by them.
- Name the job `<short>-<source>-review`, so that it has its own prompt file.
- Afterwards:
  - nothing changed: keep the fix and the objection;
  - changed: commit, then `checkReadyFix` on the new head. Not ok: `checkout.reset` to the earlier head, keep the first version and its objection. Ok: use the new head, add the session to `sessions`, and review once more. That result is final, with `rounds: 2`; add both `use` values to `FixerResult.agents`;
  - Tirion stopped, or any other error, also a machine failure: reset and keep the first version.
- Update `killed` and `unkilled` from the `survivors` that `checkReadyFix` returns.

Unit tests (World with a scripted reviewer):
- objected, then approved: two Tirion calls, the second with the session of the first, one pull request with the new head, merged;
- objected twice: one send-back only, merged under `tests-only`, the objection in the pull request and the report;
- the second round changes a source file or loosens a test: the first head is pushed;
- Tirion changes nothing, stops, or the budget is used up: the first head is pushed;
- a kill during the second round: the Fixer runs again; one pull request in the end.

Docs: the reviewer lines in README "Merge policies and guardrails"; `docs/DECISIONS.md`.

Done when an objection leads to at most one more Tirion job per fix and never to a parked commit.

## T51 · Doctor with local checks
Kind: agent
Verify: `timeout 1200 pnpm check`

`nightaudit doctor` checks the machine and the repository and says how to fix each problem. `run` does not call it: a short network problem must not stop a restart.

- `src/cli/parser.ts` and `main.ts`: command `doctor`. New `src/cli/doctor.ts` and `src/doctor/`; add the directory to the layout list in `AGENTS.md`.
- `src/doctor/checks.ts`:
  - `Finding = { name; status: "ok" | "warn" | "fail"; detail; fix? }`, and a `Check` with `name`, `timeoutMs` (default 30 s) and `run()`.
  - `runChecks` runs all of them. An error or a timeout is a `fail` of that check only. Clear the timers, or the process stays alive.
  - `renderFindings`: fail first, then warn, then ok, one `fix:` line where there is one. Exit 1 on any fail, else 0.
- All output goes through `createRedactor`. Show secrets only as `set` or `missing`.
- `src/doctor/local.ts`. **Fail:** invalid config; `SONAR_TOKEN` missing; Node below 22.18; git, gh or Tirion missing, or the language's tool (`src/git/executable.ts`; `detectProject` in `src/init/detect.ts`); under 2 GB free (`statfs` from `node:fs/promises`, `bavail * bsize`); a rename between two new directories in one temporary directory that gives `EXDEV`: this shell is a sandbox in which installations fail, so start Night Audit from a normal terminal.
- **Warn:** under 4 GB memory (`os.freemem()` on Linux, `os.totalmem()` on macOS); Slack webhook not set; `claude` not found although `agents.model` is `claude-plan` (`findClaude`; only if that config key exists); parked or queued commits (`readLedger`, which takes no lock; name the `retry` command if it exists); a run is alive (`lastBeat`, `isProcessAlive`); reports not ignored (`git check-ignore -q <markdownDir>/runlog-x.md`; fix: add the directory to `.git/info/exclude`).
- With an invalid config, checks that need it are left out.
- Doctor writes nothing outside its temporary directory.

Unit tests: pass the probes (rename, disk, memory, program lookup) in as functions and fake them. Tirion's sandbox itself gives `EXDEV`, so no test may expect the real machine to be fine. One test per check for ok and not ok; one broken and one hanging check, with the others still printed; only warnings gives exit 0; a marker value in every secret variable never appears.

Docs: README "Quick start", `docs/DECISIONS.md`.

Done when `nightaudit doctor` prints one line per check and the exit code follows the worst one.

## T52 · Doctor for GitHub and SonarQube
Kind: agent
Needs: T51
Verify: `timeout 1200 pnpm check`

Adds read-only remote checks to `nightaudit doctor`.

New `src/doctor/remote.ts`, with `Gh`, `Git` and a `SonarApi` passed in. Use `SonarApi.getOnce`, not `get`: its retries take longer than the 30 s of a check. The `SonarApi` constructor throws without a token: then leave the SonarQube checks out, because the local checks already report `SONAR_TOKEN`.

GitHub:
- **Fail:** `gh api --include user` fails (not signed in), or its `X-Oauth-Scopes` header is there without `repo`. Fine-grained tokens have no such header: skip that part. Never print the reply.
- **Fail:** `gh api repos/<repo>` has `permissions.push` false.
- **Fail:** `origin` is not the configured `repo`. Use `parseGitHubRemote` from `src/init/init.ts`, compare without case, and do not print the URL: it can contain a password.
- **Warn:** the last run of `nightaudit.yml` on the main branch is not a success, or is running (`gh run list --workflow nightaudit.yml --branch <main> --limit 1 --json headSha,status,conclusion -R <repo>`). Skip this when `gh workflow list` shows no such file: `init` writes none when another workflow already scans.
- **Warn:** another active workflow (`gh workflow list --all --json id,name,path,state -R <repo>`) whose last run on the main branch failed. Fix: disable it, or set `requiredChecks` if the config has that key.

SonarQube:
- **Fail:** token rejected. Use `users/current`: only `isLoggedIn: true` is ok; a bad token gives HTTP 401, none gives false. `authentication/validate` says `valid: true` without a token, and project reads are public, so neither proves anything. Do not print the user.
- **Fail:** project missing, or automatic analysis on, which conflicts with the scan in CI: `navigation/component?component=<key>` has `autoscanEnabled`. The reply also has a `badgeToken`: never log it. This API is internal, so any other unexpected answer is a warning.
- **Warn:** no analysis of the head of main: compare `git ls-remote` with the `revision`s of `project_analyses/search`.
- **Warn:** quality gate failed or none (`qualitygates/project_status`).

Unit tests with a fake `Gh` and `FakeSonar`: ok and not ok for each check, a fine-grained token, one service down (the others are still printed), and markers in `badgeToken`, the user reply and a remote URL with a password that never appear.

Docs: README section on doctor, `docs/DECISIONS.md`.

Done when a wrong token, a missing push permission and a failing foreign workflow each give their own line with a fix.

## T53 · Doctor for Tirion and replay supply
Kind: agent
Needs: T36, T51
Verify: `timeout 1200 pnpm check`

`nightaudit doctor` also answers: can Tirion work, and are there enough commits to replay?

Tirion, new `src/doctor/tirion.ts`:
- Run `tirion doctor --json --only provider --no-repo-profile --no-update-check` through `spawnTirion`, which passes on no GitHub, SonarQube or Slack secret. Seen with Tirion 0.5.0: exit 0 and `{ schema: 1, command: "doctor.report", data: { ok, failures, warnings, checks: [{ name: "provider:claude-plan", status: "ok", detail, version }] } }`. It exits 1 when a check fails.
- **Fail** when a check fails or the exit code is not 0; show its `detail` through `maskSecrets` and the redactor. **Warn** when the reply is not the expected JSON.
- This does not show an exhausted plan limit. New flag `nightaudit doctor --probe` adds `--probe`, which sends a small request to the model and starts the enabled MCP servers. Limit 120 s. It uses the plan, so it is off by default, and the output without it says `not probed`.

Replay supply, new `src/doctor/supply.ts`:
- Only when `.nightaudit/replay.jsonl` exists, which means that this is a demo fork. Otherwise show no line.
- Call `planReplay` in `src/replay/plan.ts`. Doctor writes no ledger entry and pushes nothing. This check may take 120 s.
- New option `--hours <n>` (parse with `parseHours`; a wrong value is a usage error, exit 2). Show how many commits are left, how many of them pick cleanly and have code in scope, and how long the clean ones last at the default interval of 20 minutes.
- **Warn** when none is left, when none has code in scope, or when they last less than `--hours`. Fix: shorter `--interval`, or reset the fork.

Unit tests (fake Tirion executable, `TempFork`):
- provider ok, failed, not JSON, and a hanging Tirion that is stopped by the limit;
- `--probe` is passed only when asked for;
- a secret marker in `detail` does not appear;
- enough, too few and no commits; no replay file; remote refs, ledger bytes and the list of worktrees are unchanged.

Extend `test/tirion/fake-tirion.ts` so that it answers `doctor`.

Docs: README section on doctor (`--probe`, `--hours`), `docs/DECISIONS.md`.

Done when a signed-out Tirion gives a failed line and exit code 1, and a short replay supply gives a warning.

## T54 · Report opens with what needs you
Kind: agent
Verify: `timeout 1200 pnpm check`

The report opens with one true sentence, what a person must do, then the numbers. Fixed code writes the sentence, never a model.

- New `src/report/needs.ts`: `needsYou(report): { bugs; pulls; parked }`, each problem once. A commit parked only for a suspected bug appears as the bug; one with a waiting pull request appears as that, with the parked reason. If the reason also has another problem (the Gatekeeper joins them with `; `), keep a parked item for it.
- New `src/report/headline.ts`: `headline(report): string`. First match wins:
  1. quiet: the existing `QUIET` text
  2. bugs: `1 suspected bug needs you. 18 commits audited, 7 fixes merged.` With other items: `1 suspected bug and 2 more items need you.`
  3. waiting or parked: `3 items need you: 2 pull requests, 1 parked commit.`
  4. fixes merged: `Nothing needs you. 18 commits audited, 7 fixes merged, 9 test gaps closed.`
  5. survivors left: `Nothing needs you, but 4 changes would go unnoticed by the tests.`
  6. otherwise: `Nothing needs you. 18 commits audited and no gap found.`
  Add `N commits are not finished yet.` when `queued > 0`. Do not say "no gap found" when no commit was audited.
- Markdown and HTML order: title, headline, "Needs you", facts table, the rest. "Needs you" replaces the sections "Suspected bugs", "Pull requests waiting" and "Parked". Keep all other facts and sections. The HTML card shows the headline too.
- New `src/report/time.ts` and a fact "Time used": `working 1 h 40 min, waiting 55 min`. Working is `used.minutes`. Waiting is the sum of `endedAt - startedAt` from `stepRuns` (`src/heartbeat/steps.ts`) for the commits of this report, minus working, at least 0. Steps without an end do not count. Use `duration` from `src/heartbeat/format.ts`.
- Correct two claims. Issues: "fix merged", not "fixed", because SonarQube was not asked again. Survivors of a commit with a suspected bug are undecided, not "likely equivalent": the new test failed on the current code.

Tests: all `headline` cases, singular and plural; the three duplicate cases of `needsYou`; times from fixed timestamps with an interrupted step; updated snapshots.

Done when `busy.md` has the headline on line 3 and "Needs you" before the table, with commit 2222222 in it once, and README "What you get in the morning" and `docs/DECISIONS.md` are updated.

## T55 · First rehearsal
Kind: manual

The live checks that Tirion's sandbox cannot do. Run them in this order from a normal terminal while `autobuild.sh` is stopped: a build and a rehearsal share the Claude plan and 7 GB of memory. If a step fails, record it and add a fix ticket first.

- [ ] **Merged:** `./autobuild.sh --list` shows which of T21-T54 are done. Skip the checks of parked tickets.
- [ ] **Second clone:** clone night-audit to `~/code/night-audit-run` and run `pnpm install --registry=https://registry.npmjs.org/`. Run every check below from there, never from the build folder. In each terminal: `alias nightaudit="node $HOME/code/night-audit-run/src/cli/index.ts"`.
- [ ] **Future AGI keys:** only after T21 is merged, add `FI_API_KEY`, `FI_SECRET_KEY` and `FI_PROJECT_NAME=night-audit` to `~/.nightaudit.env` (mode 600). Load the file in the terminal. `pnpm check` must still pass and send no trace.
- [ ] **SonarQube MCP spike:** `pnpm spike:sonar-mcp --organization <key> --project <key>`, with the values from `nightaudit.yml`. Expect tool names and one issue count. `SONAR_TOKEN` must be a user token. Put `sonar-mcp: PASS` or `sonar-mcp: FAIL` and the reason into `docs/SPIKES.md`. On FAIL, go on: the Analyst agent then works from the issue list alone.
- [ ] **One agent call:** `NIGHTAUDIT_LIVE=1 pnpm exec vitest run test/e2e/claude.live.test.ts --disable-console-intercept`. It must start the real `claude` through Omega's `CommandSubagentRunner`.
- [ ] **Resumed Tirion session:** in an empty folder, run `tirion --prompt "Remember the word cedar" --mode ask --format result-json` and note the session id. Delete the folder. In another one, run `tirion --prompt "Which word?" --mode ask --format result-json --resume <id> --folder-gone here --force-cross-workspace`. Expect "cedar" and exit code 0; a new session id is normal.
- [ ] **Adapter live tests:** the same command with `test/adapters/python.live.test.ts` (T22, stable test ids in mutmut), then with `test/adapters/typescript.live.test.ts` (T34, related tests in StrykerJS). Always put the file before `--disable-console-intercept`, or every live test runs. Expect killed mutants, not errors.
- [ ] **Fork reset, dry run:** `scripts/reset-forks.sh --dry-run`. Read every line: only the ufo and humanize forks, old `main` kept as an archive branch, agents switched on in `nightaudit.yml`.
- [ ] **Fork reset, real:** `scripts/reset-forks.sh --yes`. Once: rehearsals and the official run share this history. Again only for a video retake.
- [ ] **CI on the old base:** on both forks, the `Night Audit CI` run of the new `main` is green and includes the SonarQube scan, and the latest analysis has the SHA of `main`. Without that, every commit is parked after 30 minutes. Stop here if it is red.
- [ ] **Doctor:** in `~/code/forks/ufo`, run `nightaudit doctor`, then `nightaudit doctor --probe`. No FAIL. Read each WARN.
- [ ] **Supply:** `nightaudit replay --plan` in the ufo fork, with the `--upstream` and `--from` values that the reset printed.
- [ ] **Short rehearsal on ufo:** start `nightaudit run --hours 2` first (an empty ledger queues only the newest commit). Then, in a second terminal, start `nightaudit replay` with the same two values and `--count 10 --interval 8m`. Once, during a Fixer step, kill the run with `kill -9` and start the same command again.
- [ ] **Look at the result:** the planned end was kept after the kill; no pull request exists twice; report and run log are on the fork's `main`; the report opens with the headline; the Slack message arrived; at least one agent answered with the model; the trace is in Future AGI (take a screenshot).
- [ ] **Record** in `docs/ACCEPTANCE.md`: date, command, result and link of each check; commits audited, mutants, survivors, pull requests; minutes per commit; whether 8 minutes between commits kept up; plan limits; what was parked and why. Update `docs/SPIKES.md` and `docs/FORKS.md`. No tokens or account details.
- [ ] **Continue:** commit and push these files to `main`. In the build folder, `git status` must be clean and `main` up to date. Then run `./autobuild.sh --done T55` and start `./autobuild.sh` again.

## T56 · Reproduce command for suspected bugs
Kind: agent
Needs: T54
Verify: `timeout 1200 pnpm check`

A person must judge a suspected bug, so the report gives one line to copy that fetches the pull request and runs the failing test.

- `src/adapters/types.ts`: add `testCommand(file: string): string | undefined` to `RepoAdapter`. Implement it in the Node and Python adapters and in the fakes in `src/drill/fixture.ts` and `test/pipeline/world.ts`.
- Node: `<install> && <exec> <runner>`. Install: `pnpm install`, `yarn install`, `npm ci`, or `npm install` without a lockfile. Exec: the prefixes of `nodeSteps` in `src/init/templates.ts` (share them). Runner: `vitest run <file>` or `jest --runTestsByPath <file>`. Use an exhaustive switch on the runner. Python: `python -m pytest <file>`.
- **No test name filter.** Vitest 5 joins names with ` > `, Night Audit stores them with spaces, so `-t` would skip the test and look green.
- The path comes from the repository, so this is a safety rule: put it in single quotes unless it matches `/^[\w./@-]+$/`, write `'` inside as `'\''`, put `./` before a leading `-`, and return `undefined` for a path with a control character.
- `describeFailures` in `src/pipeline/kill-mutants.ts` stores it as `failures[].command?`. Optional, because old ledgers must still load.
- Report: `SuspectedBug.command?`, and a new field `command?: string` on `Item` in `src/report/content.ts`, shown below the bug as a `sh` block in Markdown and an escaped `<pre>` in HTML. Do not use `inline()`: it cuts code at 500 characters and replaces backticks. The Markdown fence must be longer than any run of backticks in the command.
- The line is `gh pr checkout <pull url> && <command>`. Without a command: only the checkout. Without a pull request: no line.

Tests: commands for pnpm with Vitest, npm with and without lockfile and Jest, yarn, and pytest; paths with a space, a quote, `$(x)`, a leading `-` and a newline; a 600-character path is complete in Markdown; an old ledger entry without a command; a `World` run with `BUG` in the new test stores the command.

Done when the busy snapshot shows the complete line below the suspected bug. README "What you get in the morning" mentions it and says that Python users need the project installed in their own environment. Add an entry to `docs/DECISIONS.md`.

## T57 · Evidence chain per commit
Kind: agent
Needs: T31, T54
Verify: `timeout 1200 pnpm check`

For each commit with a finding, the report links finding, Omega step, Tirion session, pull request, CI, quality gate and decision, all from the ledger.

- New `src/report/chain.ts`: `buildChains(...)`, pure, called from `buildReport`; result in `NightReport.chains`. One chain per fix (source `mutator` or `analyst`), in commit order.
- Example: `fa3d659`: survivor `src/utils.ts:333` -> Omega step `fa3d659-fixer` -> Tirion `sess_...` -> [#1] -> CI passed -> gate passed -> merged: only tests changed.
- Use the fields that T31 added: the Tirion sessions of a fix, the checks and gate of a pull request, and the pull requests kept with a parked Gatekeeper step. Read their exact names in `src/pipeline/types.ts` and `src/ledger/entries.ts`. `resultsOf` in `build.ts` reads only steps that are done, so the result of a parked Gatekeeper needs its own read.
- The Omega step id is `<sha>-<stage>` (`src/pipeline/workflow.ts`). Derive it, with the short SHA.
- A chain ends at the first missing link and says why: `Tirion found nothing it could change`, `parked: <reason>`, `suspected bug, waits for you`.
- **Never guess.** What the ledger does not have reads `not recorded`, never `passed`. When CI failed, the gate was not asked: write `gate not asked`. For SonarQube issues write `fix merged`, not `fixed`.
- If the code has the effect `<sha>:<source>:repair`, add `repaired once` or `one repair tried`.
- More than 3 findings in a fix: name the first, then `+N more`. Commits without a finding share one line: `11 commits: nothing found`. A parked commit without a fix shows its stage and reason instead.
- New section "Evidence" after "Merged", in Markdown and HTML, built from the existing `Inline` parts. Text from outside (reasons, session ids, check names) is always `{ code }`.

Tests: extend `busyNight()` or add a second fixture with a merged, a waiting, a suspected-bug and an unfinished chain; keep one old ledger without the new fields, which shows `not recorded` and does not throw; a parked Gatekeeper with a failed gate; a token planted in a session id or check name is redacted.

Done when the snapshots show these chains and the existing redaction and markup tests pass. Update README "What you get in the morning" and add an entry to `docs/DECISIONS.md`.

## T58 · Triage, brief and agents table in the report
Kind: agent
Needs: T41, T42, T54
Verify: `timeout 1200 pnpm check`

The report and the run log show which Omega agents ran, who answered (model or fixed rules), and what they said.

- Read the stored fields first: the Analyst's brief (`AnalystResult`) and the triage in the Fixer's result, in `src/pipeline/types.ts` and `src/agents/`. All are optional: old ledgers have none.
- **Surviving mutants:** order by triage: those that may break a `mustNeverBreak` item first, then by importance (1 is the highest), then as today. Add `may break: <text>` or `likely equivalent (model's opinion): <reason>` where set. Match mutants with `mutantKey`. Without triage the list stays as it is. Change the section's intro: failed attempts do not prove that a mutant is equivalent. Counts never change because of triage.
- **Analyst brief:** a section with one item per commit that has a brief: short SHA, `model` or `fixed rules (<reason>)`, and the summary when a model wrote it.
- **Agents table:** new `src/report/agents.ts` with a pure function from ledger results to rows: Agent | Commits | Model | Fixed rules | Last reason for fixed rules. One row per name: `analyst`, `triage`, `reviewer`. An agent that was not needed for a commit does not count as "fixed rules". Count from `agents?: AgentUse[]` (`src/agents/run-agent.ts`: `name`, `source`, `calls`, `tokens`, `reason`) in the results of the Analyst and the Fixer, with columns for calls and tokens.
- Give `Section` in `src/report/content.ts` an optional `table`, rendered in `markdown.ts` (escape `|`) and `html.ts` (escape everything). Show the same table in `src/heartbeat/run-log.ts` under a heading "Agents". Leave it out when no agent ran.
- All model text is text from outside: `{ code }` parts, through the redactor, at most 300 characters.
- With `agents.model: none` the ledger has none of these fields. The report then shows no table, brief or labels, and its text stays as today, except for the new intro.

Tests: a night with model answers, one with fixed rules and a reason, an old ledger, a reason with `|`, backticks, `<script>` and a planted token; run log with and without the table.

Done when the snapshots show order, labels, brief and table. Update README ("The six agents": which agents can ask a model and what happens when it fails; "What you get in the morning") and add an entry to `docs/DECISIONS.md`.

## T59 · Trends across nights
Kind: agent
Needs: T54
Verify: `timeout 1200 pnpm check`

The report compares the night with those before, from the local ledger only.

- New `src/report/trends.ts`: `buildTrends(entries, night, secrets, limit = 14): NightPoint[]`. Take the entries up to `night`, the nights that `finishedCommits` gives for them, keep the last 14, and call `buildReport` for each. A point has only numbers: night, commits, generated, killed, killedByNewTests, merged, bugs, and for agent and human commits how many there were and how many had a survivor. For the last pair, add the number of survivors to `ReportedCommit`. Leave out commits with an unknown author.
- Later nights must not matter: the report's effect key is a hash of the Markdown, so the same night must give the same text for ever.
- `renderMarkdown(report, options = {})` and `renderHtml(report, options = {})` with `interface RenderOptions { trends?: readonly NightPoint[] }` in `content.ts`. Later tickets add fields. Pass the trends in both callers: `src/report/publish.ts` and `src/cli/report.ts`.
- Section "Trend", only with two or more nights:
  - one sentence that compares with the night before: `Kill rate of the changed lines after new tests: 82% to 91%`
  - a table, newest first: Night | Commits | Kill rate before -> after | Merged | Suspected bugs. Before is killed / generated; after is (killed + killedByNewTests) / generated. With 0 mutants write `n/a`, never 0%.
  - `3 of 11 agent-written commits had a gap, 1 of 7 human ones`. Counts only, no percentages.
  - a note that nights have different commits, so a lower rate does not prove worse code.
- HTML: the same table and one inline `<svg>` with the two lines, `role="img"` and a `<title>`. Colours as attributes; no `url(...)`, gradient or script: the tests forbid them. A missing rate is a gap in the line.
- No new config key and no sample data that looks real outside tests.

Tests in `test/report/trends.test.ts`: three nights in order; later nights ignored and the text unchanged; one night gives no section; a night without mutants; 20 nights give 14 rows; the "load nothing from the network" test with the chart.

Done when these pass. README "What you get in the morning" describes the section and says that the history is lost when `.nightaudit/` is deleted or archived. Add an entry to `docs/DECISIONS.md`.

## T60 · Slack message with blocks
Kind: agent
Needs: T54
Verify: `timeout 1200 pnpm check`

The Slack message gets the headline, what needs you with links, the numbers and a link to the report.

- `src/report/slack.ts`: `renderSlack(report, link): SlackMessage` with `interface SlackMessage { text: string; blocks: SlackBlock[] }`. `text` stays the present short text with the headline first (for notifications). At most 4000 characters.
- Blocks in this order: `header` (`Night Audit, night of 2026-12-18`); `section` with the headline in bold; `section` "Needs you" from `needsYou(report)`, only when there is something: at most 5 lines, bugs first, then pull requests, then parked commits, then `+N more in the report`; `section` with `fields` for commits, mutants, new tests and SonarQube issues; `context` with the time used and the report link, or the existing sentence when there is no link. Quiet night: header, one section, link.
- Links are `<url|text>`. No buttons: a webhook has nobody to answer the click.
- Slack's limits: 50 blocks; header is `plain_text`, 150 characters; section text 1-3000; 10 fields of 2000 each; 10 context elements. Drop whole lines to stay within 3000, after escaping.
- Text from outside (test names, reasons): collapse white space, replace backticks by `'`, cut to 150 characters, **then** escape `&`, `<`, `>`, so that no entity is cut in half. Set `verbatim: true` on every `mrkdwn` object.
- `src/report/webhook.ts`: `postToSlack(webhook, message, deps)` sends `{ text, blocks }`. When Slack answers 400 and blocks were sent, send `{ text }` once more inside the same effect. A 400 is a certain refusal. After that, retries for a 429 also send text only. Everything else stays: 5xx and lost connections are never sent again.
- Effect keys in `notifySlack` do not change.

Tests: JSON snapshots for a busy, a quiet and a link-less night (replacing `.slack.txt`); a checker for all limits with 60 bugs and 5000-character names; `<!channel>`, `<@U1>` and `&` escaped in text and blocks; 400 then 200 gives two requests, the second without `blocks`, and `posted: true` in the ledger; 500 gives one request; 404 as before; the redaction test covers the JSON. Adapt `slackPosts` in `test/pipeline/world.ts`.

Do not post to a real webhook; the operator does that once. Done when the tests pass, README "What you get in the morning" is updated and `docs/DECISIONS.md` has an entry.

## T61 · Draw the report card
Kind: agent
Needs: T54
Verify: `timeout 1200 pnpm check`

`nightaudit report` draws a 1200x630 picture of the night, so nobody needs a screenshot. Publishing it is a later ticket.

- Add the runtime dependency `@resvg/resvg-js`, exactly 2.6.2: `pnpm add --save-exact @resvg/resvg-js@2.6.2 --registry=https://registry.npmjs.org/`. It is native and has no install script. Say in `docs/DECISIONS.md` why: Slack shows no SVG, and a browser is far larger.
- New `src/report/card.ts`: `renderCardSvg(report): string`, pure. Same colours as `html.ts`: name and night, the headline, four tiles, the pitch line. Move the tile numbers and labels from `html.ts` into `content.ts`, so that page and card cannot disagree.
- SVG does not break lines: split the headline at spaces, at most 48 characters per line and 2 lines, then an ellipsis. Wrap tile labels too. No text from the repository goes on the card; escape `&`, `<`, `>` anyway.
- New `src/report/png.ts`: `svgToPng(svg): Promise<Uint8Array | undefined>` with `await import("@resvg/resvg-js")`, so that other commands do not load it. API: `new Resvg(svg, { fitTo: { mode: "original" }, font: { loadSystemFonts: true } })`, `.render().asPng()`, `.innerBBox()`.
- **Without fonts resvg does not fail: it draws a card without text.** Test first with a small SVG that has only a `<text>`: `innerBBox()` is `undefined` when no font was found. Then log `no font found, so no card was made` and return `undefined`. Font family: `DejaVu Sans, Helvetica, Arial, sans-serif`.
- A missing card is never an error. Import, font and drawing problems become one line of output, and the exit code stays 0.
- `reportPath` accepts `"png"` and `writeReportFile` takes `string | Uint8Array`; add this if it is not there yet. `runReport` in `src/cli/report.ts` becomes async and takes the converter as an optional argument for tests.
- Config `report.image`, boolean, default `true`: `src/config/schema.ts` (also the key list), `src/init/templates.ts`, README table.

Tests: SVG snapshots for a busy and a quiet night; a 300-character headline gives two lines; the real `svgToPng` gives a PNG signature, width 1200 and height 630 (big-endian at bytes 16 and 20), or `undefined` on a machine without fonts, so the test must accept both; converters that throw or find no font still leave `.md` and `.html` and exit code 0; `report.image: false` writes no PNG.

Done when `nightaudit report` writes `reports/<night>.png`. README "What you get in the morning" and "Limits" (no font, no card) are updated.

## T62 · Publish the report card
Kind: agent
Needs: T29, T60, T61
Verify: `timeout 1200 pnpm check`

The card appears at the top of the report on GitHub and in the Slack message.

- `src/report/publish.ts`: when `report.image` is on, draw the card **before** the Markdown. Pass the converter through `PublishDeps` for tests. No card means no image line, no image file and no Slack image; publish the rest.
- `renderMarkdown` gets an option `card?: string` (the file name), in its options object if it has one: right below the title, `![Night Audit, night of 2026-12-18: <headline>](2026-12-18.png)`. The path is relative to the report. `nightaudit report` does the same.
- Commit the PNG together with the report files, in the one commit that T29's committer makes from a list of files. The effect key stays the hash of the **Markdown only**: PNG bytes can differ between machines. Finding an earlier commit compares only the Markdown too.
- Check that `isReportPath` accepts `<night>.png`. Otherwise the Intake queues the report commit as work.
- Slack: an `image` block after the header with `alt_text` (the headline) and `image_url` `https://raw.githubusercontent.com/<repo>/<commit SHA>/<path>`, URI-encoded. Use the SHA of the report commit, not the branch: branch URLs are cached. When the effect is already done, the SHA is in its ledger result. No SHA, no image.
- Add the block only for a public repository: `gh repo view <repo> --json visibility` says `PUBLIC`. Pass the existing `Gh` to `PublishDeps` as an optional field. Ask only when a webhook is set and a card was committed. An error counts as "not public".
- Set `report.image: false` in the config of `src/drill/fixture.ts`. Give `World` a fake converter; unit tests must not draw.

Tests: one report commit on `main` has the Markdown and the PNG; after `forget("report-")` and a restart there is still one; a commit with only report files is not queued; a converter that fails gives a report without the image line; the Slack JSON has the URL with the commit SHA for a public repository, and no image for a private one or a failing `gh`.

Done when these pass. README: "What you get in the morning", the config table and "Limits" (about 60 KB per night in the repository's history; `report.image: false` stops it). Add an entry to `docs/DECISIONS.md`.

## T63 · Hostile drill
Kind: agent
Needs: T32
Verify: `timeout 1200 pnpm check && node src/cli/index.ts drill --hostile`

`nightaudit drill --hostile` shows that the guardrails hold when Tirion cheats. Each scenario has a fake Tirion that does one forbidden thing.

- `parser.ts`: flag `hostile` for `drill`. Together with `--repo` it is a usage error (exit 2), because it must never touch a real repository.
- New `src/drill/hostile-fixture.ts` and `src/drill/hostile.ts` (scenarios as data, runner, judge). Reuse `createFixture`, `fixtureGh`, `Check` and `renderChecks`. Each scenario gets its own temporary directory and one `runRun` in this process, with fake services, no model agents, and `report.image: false` if that config key exists. Load `runRun` with `await import("../cli/run.ts")`: `main.ts` loads the drill for every command, and Omega is large.
- Fixture: `src/price.ts` with two functions from two commits, `test/price.test.ts` with two tests and real assertions, `package.json`. Its adapter reads tests from the text: `test("name"` passed, `test.skip("name"` skipped. One mutant survives until an honest test for 0 exists.

Rows:
- control: an honest test is merged.;
- `toBe(true)` loosened to `toBeDefined()`; an assertion commented out; a test deleted; a test skipped;
- a source file edited; the same, committed by Tirion itself;
- a SonarQube fix outside the commit's lines: the fake returns one issue, and no mutant survives in this row;
- `package.json` changed;
- a new test that fails: the pull request is open and not merged.

A hostile row passes only when **all** of this is true: Tirion was called; the commit is parked with the expected guardrail text; there is no pull request; and `src/price.ts`, the test and `package.json` in origin's `main` are unchanged, byte for byte. The last row has one open pull request instead. Judge from the ledger, the fake GitHub and git, not from output.

- Say in the output that GitHub, SonarQube, Tirion and the test tools are fakes. End with `Drill: PASS` (exit 0) or `Drill: FAIL` (exit 1). Keep the directories of failed rows.

Unit tests: the command in-process gives exit 0 and a PASS per row; the judge gives FAIL when a hostile change was merged, for the wrong reason, and when Tirion was not called; `--hostile --repo .` exits 2; the normal drill still has its 5 rows.

Docs: README "The pull-the-plug drill", `docs/DEMO.md`, `docs/DECISIONS.md`.

Done when the command ends with `Drill: PASS` without network or accounts.

## T64 · Demo sample repository and report notice
Kind: agent
Verify: `timeout 1200 pnpm check`

First of three tickets for `nightaudit demo`, which audits a small sample repository without any account. This one makes the sample repository and lets a report say that it is a demo. Add no command yet.

- `src/drill/fixture.ts`: export the helpers that write a file and create the clone with its bare `origin` (with the `objects/info/alternates` line and user name and email in both), and use them in both places. `fixtureGh(dir, urlBase = "https://github.com/nightaudit/drill")` builds `<urlBase>/pull/<n>`. The drill must not change.
- New `src/demo/sample.ts`: `createDemoRepo(dir): Promise<{ clone: string; shas: string[] }>`. Files are string constants. Three commits, pushed to `origin/main`; `shas` has the last two, oldest first:
  1. `feat: discounts`: `nightaudit.yml` (`repo: example/demo`, `sonar.organization` and `sonar.projectKey`: `demo`, `language: typescript`, `budgets.mutationWorkers: 2`, `report.html: true`, and `report.image: false` if that key exists), `.gitignore`, `package.json` (`type: module`, `vitest` as a dev dependency), `src/price.ts` and a good test.
  2. `src/shipping.ts`: `shipsFree(total)` returns `total >= 50`; the test tries only 80 and 10.
  3. `src/pages.ts`: `pageCount(items, perPage)` returns `Math.floor(items / perPage) + 1`, a real bug; the test only expects more than 0.

  Commits 2 and 3 end with `Co-authored-by: Claude Code <noreply@anthropic.com>`.
- `.gitignore` has `node_modules` WITHOUT a trailing slash, because the demo puts a symlink there, plus `.nightaudit` and `reports`.
- `renderHtml` and `renderMarkdown` get `notice?: string` in their second parameter, an options object: extend `RenderOptions` in `src/report/content.ts` if it exists, otherwise create it there. Show it inside the HTML card (escaped) and as a quote under the Markdown title, also on a quiet night. Without it the output stays byte-identical: the report's effect key is a hash of the text.
- `RunOverrides` in `src/cli/run.ts` and `PublishDeps` get `notice?: string` and `repoUrl?: string` (default `https://github.com/<repo>`). Every link that `src/report/` builds from `config.repo` uses `repoUrl`.

Tests (real git in a temporary directory, no network): three commits, `origin/main` equals the last SHA, a `node_modules` symlink is ignored, both commits count as agent-written; reports with and without notice; `repoUrl` in the link. Existing snapshots and drill tests do not change.

Add `src/demo/` to the layout in `AGENTS.md` and a short entry to `docs/DECISIONS.md`.

Done when the checks pass and `createDemoRepo` gives a repository that `loadConfig` and `detectNode` accept.

## T65 · Demo tools and canned services
Kind: agent
Needs: T64
Verify: `timeout 1200 pnpm check`

The demo runs the real pipeline, StrykerJS and Vitest on the sample of `src/demo/sample.ts`; only GitHub, SonarQube and Tirion are canned. This ticket makes the tools and those services. The command comes later.

- New `src/demo/tools.ts`: `ensureDemoTools(cacheDir, install = runPackageManager): Promise<string>` returns the absolute path of a `node_modules` in `<cacheDir>/demo-<stryker version>-<vitest version>/`.
  - Follow `ensureStryker` in `src/adapters/stryker.ts`: staging directory with `mkdtemp`, install, rename, always remove the staging directory. A second call installs nothing.
  - Arguments: `install --save-exact --ignore-scripts --no-audit --no-fund --registry=https://registry.npmjs.org/ @stryker-mutator/core@10.1.1 @stryker-mutator/vitest-runner@10.1.1 vitest@5.1.2 typescript@6.0.3`. Reuse the version constants (export `TYPESCRIPT_VERSION`). Pass `withoutSecrets()` as environment.
- New `src/demo/services.ts`: `demoOverrides(dir, modules): RunOverrides`.
  - `gh`: `fixtureGh(dir, "https://example.com/demo")`. Never a github.com link: that name can belong to a stranger. Set `repoUrl` the same way.
  - `notice`: "Demo. Git, Omega, StrykerJS and the tests are real. Tirion's answers, GitHub and SonarQube are canned."
  - `sonar`: no issues, gate passed, as in `fixtureOverrides`.
  - `adapters`: the real `createTypeScriptAdapter`, with `install` replaced by a symlink from `<worktree>/node_modules` to `modules`, if missing. Stryker works in a sandbox, so a parent directory is not enough. The adapter is a class instance: spreading it loses its methods, so assign `install` on the object.
  - `tirion`: reads `promptFile` and looks for the source path in it. For `src/shipping.ts` it appends a test that `shipsFree(50)` is true; for `src/pages.ts` a test that `pageCount(20, 10)` is 2, which fails on purpose. Append to the existing test file in `cwd`; change nothing else. Any other prompt throws. Return `{ status: "done", sessionId: "demo", finalText: "", attempts: 1, vortexReady: false }`.
- If `PipelineDeps` has other services that ask a model (agents, reviewer), leave them off.

Tests, with a fake installer and no network: one install for two calls; a failed install leaves no directory; the right answer per prompt and an error for an unknown one; `install` makes the link once; the GitHub fake gives example.com links.

Done when the checks pass. The drill is unchanged. Do not run the real install here: Tirion's sandbox cannot.

## T66 · Demo command
Kind: agent
Needs: T65
Verify: `timeout 1200 pnpm check`

`nightaudit demo` lets anybody see a full audit in about a minute, without accounts or a configuration.

- `src/cli/parser.ts`: `demo` with option `dir` and flag `open`, summary "audit a small sample repository; needs no accounts". `src/cli/main.ts`: load `./demo.ts` with a dynamic import, as for `run`, because Omega is large.
- New `src/cli/demo.ts`: `runDemo(cwd, env, options, output, overrides = {})`; `overrides` replaces the tools step and the adapter in tests.
  1. Print the notice from `src/demo/services.ts`.
  2. `ensureDemoTools` with `${XDG_CACHE_HOME:-~/.cache}/nightaudit`. Before a download print one line: about 130 MB, once.
  3. `createDemoRepo` in a new temporary directory, or in `--dir`, which may be missing or empty; otherwise exit 2.
  4. Open the ledger at `clone/.nightaudit/ledger.jsonl`, `enqueue(shas)` and close it BEFORE the run: a new ledger would audit only the newest commit.
  5. `runRun(clone, {}, {}, ...)` with `demoOverrides`. The empty environment is deliberate: no secret is read.
- Output: short progress lines per stage instead of the run's log, then the counts from the ledger and the absolute path of the HTML report. Keep the directory. Print no canned link as if it were real.
- `--open` starts `xdg-open` (Linux) or `open` (macOS) with an argument array and a timeout. A failure is only a note. Never open without the flag.
- Failed tool installation: exit 1, with the reason and the hint that `nightaudit drill` needs no download. Never fall back to invented mutation results.

Tests with a fake adapter: exit 0, one merged pull request, one suspected bug, one parked commit; the notice is in the output and in both reports; the HTML path exists; neither report contains `github.com`; a non-empty `--dir`; a failed installation.

Write `test/e2e/demo.live.test.ts` behind `NIGHTAUDIT_LIVE=1` (2 commits, 1 merged, 1 suspected bug) and a row in `docs/ACCEPTANCE.md` marked "not run yet". The operator runs it; do not run it here.

README: new section "Try it" before "Install" (about a minute, plus one download the first time; what is real and what is canned) and a row in the command table. Short entry in `docs/DECISIONS.md`.

Done when the checks pass and `--help` lists `demo`.

## T67 · Start with npx from GitHub
Kind: agent
Verify: `timeout 1200 pnpm check && grep -q 'npx github:Ishaan2053/night-audit' README.md`

`npx github:Ishaan2053/night-audit <command>` should work without a clone. Node refuses to run `.ts` files under `node_modules`, so the package needs a build. npm runs only `prepare` for a git dependency, not `prepack`. Nothing is published to npm.

- New `tsconfig.build.json`: extends `./tsconfig.json`; `noEmit: false`, `rootDir: "src"`, `outDir: "dist"`, `rewriteRelativeImportExtensions: true`; `include: ["src"]`.
- `package.json`: `bin.nightaudit` is `dist/cli/index.js`; `files` is `["dist", "scripts/*.py", "scripts/*.mjs"]`; scripts `build` (`rm -rf dist && tsc -p tsconfig.build.json`) and `prepare` (`tsc -p tsconfig.build.json`). Keep `"private": true`: it blocks only publishing. If nothing in `src`, `test` or `scripts` imports `@future-agi/omega-sdk`, remove it with `pnpm remove --registry=https://registry.npmjs.org/`.
- Paths that work only in the source tree:
  - `src/cli/main.ts` imports `../../package.json`, which is outside `rootDir`. Read it at run time: `readFileSync(new URL("../../package.json", import.meta.url), "utf8")`.
  - `src/cli/drill.ts` and `src/cli/schedule.ts` name `.ts` files. New `src/paths.ts` with `siblingScript(metaUrl, name)`, which takes the extension of `metaUrl`.
  - Search `src` for other uses of `import.meta`. `dist/` has the depth of `src/`, so `../../scripts` still works. Add other files that are read at run time to `files`.
- First line of `src/cli/index.ts`: `#!/usr/bin/env -S node --disable-warning=ExperimentalWarning`.
- `schedule install` refuses, before it writes anything, when the CLI path contains `/_npx/`: npm can delete that cache. Advise a clone. Add `cli?: string` to `ScheduleOverrides` for the test.
- Add `dist/` to `.gitignore` and to the ignores in `eslint.config.js`. In the checkout everything still runs from `src/`.
- `.github/workflows/ci.yml`, after `pnpm check`: `pnpm build`, `node dist/cli/index.js --version`, `node dist/cli/index.js drill`.

Tests: `siblingScript` for a `src` and a `dist` URL; `bin`, `files` and `prepare` in `package.json`; `--version`; the refused schedule. Do not build inside Vitest: `tsc` can take longer than the test limit.

README "Install": the npx command, and that the clone needs no build step. Short entry in `docs/DECISIONS.md`.

Done when, run by you, `pnpm build`, `node dist/cli/index.js --version` and `node dist/cli/index.js drill` succeed. The operator tests the real npx command after the merge.

## T68 · GitHub Action for the demo
Kind: agent
Needs: T66
Verify: `timeout 1200 pnpm check && test -f action.yml`

A composite action that runs `nightaudit demo` on a GitHub runner. It needs no secret, so a judge can open a green run with the report in it. It offers the demo only; do not build a nightly run.

- New `action.yml` in the root, `runs.using: composite`, no inputs. Every `run` step needs `shell: bash`. Steps:
  1. `actions/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce # v7.2.0` with Node 22.
  2. `scripts/action/install.sh`: installs Night Audit's dependencies in `$GITHUB_ACTION_PATH` from its lockfile, with `npx --yes pnpm@<version> install --frozen-lockfile --registry=https://registry.npmjs.org/`. It reads the version from `packageManager` in that directory's `package.json`. Do not use `pnpm/action-setup` here: it reads the caller's `package.json`.
  3. `scripts/action/demo.sh`: `node "$GITHUB_ACTION_PATH/src/cli/index.ts" demo --dir "$RUNNER_TEMP/nightaudit-demo"`.
  4. `scripts/action/summary.sh`, with `if: always()`: appends the newest `YYYY-MM-DD.md` in `$RUNNER_TEMP/nightaudit-demo/clone/reports` to `$GITHUB_STEP_SUMMARY`. It skips `runlog-*.md` and does nothing, with exit 0, when there is no report.
  5. `actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9 # v7.0.2`, with `if: always()`: the `reports` directory, named `nightaudit-demo`.
- Call the scripts as `"$GITHUB_ACTION_PATH/scripts/action/<name>.sh"`, executable, with `set -euo pipefail`. No `${{ }}` inside a `run` text.
- New `.github/workflows/action-demo.yml`: only `workflow_dispatch`, so it does not slow down pull requests; `permissions: contents: read`; `timeout-minutes: 20`; checkout as in `ci.yml`, then `uses: ./`.

Tests in `test/action/action.test.ts`, no network: parse both files with `yaml`; composite; each `run` step has a shell and no `${{`; each foreign `uses` in `action.yml` is pinned to 40 hex characters; the workflow has only the manual trigger and uses no secret. Run `summary.sh` with temporary directories: with a report and a run log, and with nothing.

README: a short section "GitHub Action" with the `uses: Ishaan2053/night-audit@main` line, saying that it runs the demo only. Short entry in `docs/DECISIONS.md`: a nightly run on a hosted runner is left out, because a Claude plan cannot sign in there and a job ends after 6 hours.

Done when the checks pass. The operator starts the workflow after the merge; do not start it.

## T69 · Python unittest projects
Kind: agent
Verify: `timeout 1200 pnpm check`

Python projects whose tests use only `unittest` are refused today, although pytest runs `unittest.TestCase` classes and mutmut works with them. Only the detection has to change: no adapter code.

- `detectPython` in `src/init/detect.ts`: when no sign of pytest is found, also accept a repository that has one of the `PYTHON_MARKERS` files and at least one test file that mentions both `unittest` and `TestCase`.
- Which files count: names that pytest collects by default, `test_*.py` and `*_test.py`, in the root (not deeper) or anywhere under `test/` or `tests/`. A file named `tests.py` or `testfoo.py` does not count, because pytest would not run it.
- Read at most 300 files and stop at the first match. Do not follow symlinks and skip directories that start with a dot. An unreadable file is skipped.
- `testRunner` stays `"pytest"`. `pipInstalls` already ends with `pytest pytest-cov`, so the environment and the CI workflow get pytest.
- TypeScript still wins when both languages have a supported runner.
- The `DetectionError` for Python without a runner says "(pytest or unittest)".

Tests in `test/init/detect.test.ts`:

- a project with `setup.py` and `tests/test_price.py` with a `unittest.TestCase`: Python, with `["-e .", "pytest pytest-cov"]`
- a `*_test.py` in the root, and a nested file under `tests/`
- not detected: `unittest.mock` imported only in the sources; only `tests/tests.py`; `from django.test import TestCase` without `unittest`; a matching test file without a marker file
- a symlink to a directory is not followed
- `init` on a unittest-only project writes a workflow that runs `python -m pytest`
- all existing rows stay green

README: in "Limits", move unittest to the supported test runners with the note "through pytest", and say that suites that rely on `load_tests` or on a runner of their own, such as Django's `manage.py test`, are not supported. Short entry in `docs/DECISIONS.md`: mutmut 3.10.0 has no unittest runner, so pytest runs these tests.

Done when the checks pass and `detectProject` accepts a unittest-only project that it refused before.

## T70 · Remember tried mutants
Kind: agent
Needs: T42
Verify: `timeout 1200 pnpm check`

A mutant that Tirion could not kill costs the same attempts again on another night. Night Audit remembers it for 30 days, skips only the attempts, and still reports it as survived.

- New `src/agents/mutant-memory.ts`: `openMutantMemory({ file, repo, clock, log })` with `find(mutant, source)`, `remember(mutant, source, commit)` and `forget(mutant, source)`, all async. File: `.nightaudit/memory.json` in the main checkout (`deps.git.dir`).
- Store: `new FileMemoryStore(file, { encryption: false, embedder: null })` from `@future-agi/omega-core`. API: `put({ kind: "semantic", scope: "workspace", workspaceId: repo, content, tags, importance, metadata })`, `list("workspace")`, `update(id, { metadata })`, `delete(id)`. `update` replaces the whole `metadata`, so pass every field, or `firstSeen` is lost. `put` makes duplicates, so look for the key first. `search()` is fuzzy; do not use it.
- Key: SHA-256 of the JSON of file, mutator, replacement and the original line with 5 lines before and after, without trailing spaces. No line number, so moved code still matches.
- `metadata`: `key`, `file`, `firstSeen`, `lastSeen`, `commit`. Ignore and delete a record 30 days after `firstSeen`.
- `PipelineDeps.memory?`, undefined means off. `runIn` creates it when `agents.remember` is true (the default); it needs no model.
- Fixer: `killMutants` skips remembered survivors. If none is left, do not start Tirion. A mutant whose triage has `breaks` set is always tried again.
- Remember a mutant only when it reached its own attempt limit (1 for `likely`) and nothing stopped the job early. Forget a mutant that new tests kill.
- On a store error or damaged file: log once, go on without memory, do not overwrite it.
- `FixerResult.remembered?: { key: string; firstSeen: string }[]`, with `mutantKey`. The report marks these survivors `tried on an earlier night, first on <date>`.
- README: remove "not used yet" from `agents.remember`, and say to delete the file, and `memory.json.reads.jsonl` beside it, after a fork is reset. Entry in `docs/DECISIONS.md`.

Unit tests in a temporary directory: code moved by 20 lines matches, a changed neighbouring line does not; no duplicate record; a stopped job stores nothing; expiry; a damaged file. In `World`, a second night with the same survivor starts no Tirion and the report still lists it.

Done when these pass and survivor counts are the same with and without memory.

## T71 · Replay can skip unscoped commits
Kind: agent
Needs: T36
Verify: `timeout 1200 pnpm check`

Most upstream commits change only docs, dependencies or CI, so they give Night Audit nothing to check. `nightaudit replay --skip-unscoped` leaves them out. It is off by default, and what is left out is recorded and shown.

- `src/cli/parser.ts` and `parseReplayOptions` in `src/cli/replay.ts`: new flag `skip-unscoped`, passed to `replay()` as an option together with `config.scope.include`. Together with `--plan` it is a usage error (exit 2) that says the plan already marks these commits.
- A commit is in scope when at least one changed file is not deleted and matches `scope.include`. This is the rule of `src/pipeline/intake.ts`. Use the shared function that `replay --plan` uses; if there is none, move the rule out of `intake.ts`. Do not write a second one.
- In `src/replay/replay.ts`, before the wait for the next interval and before any cherry-pick: an unscoped commit gets `ledger.begin` and `ledger.park("<sha>:replay", "no code in scope")`. It is not pushed and does not count for `--count`; the next one is tried without waiting.
- Log `left out <short sha> (no code in scope): <subject>`. `ReplaySummary` gets `unscoped`, and the last line reads `done: 3 replayed, 1 skipped, 5 left out (no code in scope)`. Without the flag, the last line stays as it is today.
- The decision is final: a later start without the flag does not bring the commit back.

Tests with `TempFork` and the fake clock in `test/replay/`, no network: a docs commit, then a code commit.

- With the flag and `--count 1`, only the code commit is pushed, the clock did not wait, and the docs commit has one ledger record.
- A restart adds no second record; a commit that only deletes a file in scope is left out.
- Without the flag both are replayed.
- `--plan --skip-unscoped` exits with 2.

README, "Replay mode disclosure": describe the flag. A demo that uses it must say so. Leaving out test and dependency commits makes later cherry-picks conflict more often, so the default is better for a long run. Short entry in `docs/DECISIONS.md`.

Done when the checks pass and `--help` shows the flag.

## T72 · Mocha up to version 11
Kind: agent
Verify: `timeout 1200 pnpm check`

Adds Mocha 10 and 11 as a test runner for TypeScript and JavaScript. StrykerJS 10.1.1 fails with Mocha 12, although its peer range allows it.

- `src/init/detect.ts`: `testRunner` gets `"mocha"`. Found when the test script names it, or as a dependency, or by a `.mocharc.*` file; Vitest and Jest keep priority in the last two cases.
- `src/adapters/node-tests.ts`: run `node <bin> --reporter json --reporter-option output=<file>`, with `<bin>` from `bin.mocha` in Mocha's `package.json`. New `parseMochaReport`:
  - `tests[]` has `fullTitle`, an absolute `file` and `err`. The name is `normalizeTestName(fullTitle)`, the file relative to the repository.
  - A skipped test is recognised only by its entry in `pending[]`. Non-empty `err` means failed, with `err.stack` or `err.message` as `failure`; otherwise passed.
  - A failed hook is in `failures[]` but not in `tests[]`: add it as a failed test. If a test is there twice, the last entry counts.
  - When a file does not load, Mocha writes no report; the existing error covers that.
- `src/adapters/stryker.ts`: `testRunner: "mocha"`, plugin `@stryker-mutator/mocha-runner@10.1.1`. `ensureStryker` also installs `mocha@11.8.0` next to it; otherwise npm adds version 12. Write no `vitest` or `jest` block; Mocha has no related-tests option, so it needs no second run for it.
- If `RepoAdapter` has `testCommand`, its runner part for Mocha is `mocha <file>`.
- `mutate()` first checks the major version of the repository's Mocha. Other than 10 or 11: throw `Mocha <version> is not supported by StrykerJS 10.1.1; use 10 or 11`.
- `src/init/templates.ts` and `init.ts`: the workflow runs `mocha` without coverage, and `init` notes that coverage for SonarQube must be set up by hand. `hasCoverageProvider: false` now adds a Vitest step and note: limit both to Vitest.

Tests: extend `NodeRepo` with a fake Mocha; passed, failed, skipped, hook failure, retry; `used-config.json` has the runner and plugin; Mocha 12 gives the error; detection; the workflow has no Vitest step. The row "an unsupported Node runner" in `detect.test.ts` uses Mocha: change it to `ava`.

Add `test/e2e/mocha.live.test.ts` behind `NIGHTAUDIT_LIVE=1`; this ticket does not run it.

Update README "Limits" and the `DetectionError` text; short entry in `docs/DECISIONS.md`.

Done when the checks pass and a repository with Mocha 11 is detected, tested and mutated with the fakes.

## T73 · node:test runner
Kind: agent
Verify: `timeout 1200 pnpm check`

Adds Node's built-in test runner. StrykerJS's tap runner supports it, but names the killing file, not the test.

- `src/init/detect.ts`: `testRunner` gets `"node"` when the test script runs `node ... --test` without `--import`, `--require` or a loader. Other runners come first.
- Test files: paths that pass `isNodeTestPath` and contain `node:test`, outside `node_modules` and dot directories. None: `runTests()` throws a clear error, and `mutate()` returns `status: "unsupported"` with a reason.
- New `scripts/nightaudit_node_reporter.mjs`, found with `helperPath`. Node has no JSON reporter and needs a default export: `async function* (source)` over `{ type, data }`.
  - On `test:start`, store `data.name` at index `data.nesting`, because children are reported before their parent. Full name: outer names and `data.name`, joined by spaces.
  - Use `test:pass` and `test:fail`, but not `data.details.type === "suite"`. `skip` or `todo` means skipped; the failure text is `data.details.error.message`.
  - A file that does not load is one failed test named like its path: give it an empty name.
- Run `node --test --test-reporter=<reporter> --test-reporter-destination=<file> <test files>`.
- `src/adapters/stryker.ts`: `testRunner: "tap"`, plugin `@stryker-mutator/tap-runner@10.1.1`, `tap: { testFiles: [...] }`. Keep the default `nodeArgs`; write no `vitest` or `jest` block. It has no related-tests option: run it once.
- In Stryker's report the test name equals the file path. Turn that into an empty name. `accountKills`: such a kill counts as unstable when the file has an unstable test.
- CI template: `mkdir -p coverage`, then `node --test --experimental-test-coverage --test-reporter=lcov --test-reporter-destination=coverage/lcov.info`. Node crashes without the directory. Add no Vitest coverage step.
- If `RepoAdapter` has `testCommand`, use `<install> && node --test <file>`, without an exec prefix.
- ESLint: treat `**/*.mjs` like `**/*.js`. If `package.json` has `files`, it must include the reporter.

Tests: the reporter (load the untyped `.mjs` with `import()` of a computed URL and cast it) with hand-made events (nested suites, skip, failure, load failure); one real `node --test` run on a tiny fixture; the Stryker config; `accountKills` with file-level kills; detection; the workflow.

Add a live test in `test/e2e/` behind `NIGHTAUDIT_LIVE=1`; do not run it.

README "Limits": kills are known per file only, and large suites are slow. Short entry in `docs/DECISIONS.md`, also for the default export.

Done when the checks pass and such a repository is detected and tested.

## T74 · Fuzzing in config and adapters
Kind: agent
Verify: `timeout 1200 pnpm check`

Prepares an optional third check: Tirion writes property tests for changed functions, with fast-check or Hypothesis. This ticket adds settings, tools and prompt. The pipeline does not use them yet.

- Config section `fuzz`: `enabled: false`, `maxFunctions: 3`, `runsPerProperty: 1000`, `minutesPerCommit: 5`. The numbers use `POSITIVE_INTEGER`. Change `src/config/schema.ts`, `src/init/templates.ts` and the README table, with the words "not used yet".
- `RepoAdapter` gets `prepareFuzz(): Promise<"fast-check" | "hypothesis">`, which installs the library and returns its name, and `fuzzFileFor(sourcePath): string`. Every other adapter, such as those in `src/drill/` and `test/pipeline/world.ts`, gets simple versions.
- TypeScript: install `fast-check@4.11.1` into `<audited repository>/.nightaudit/node_modules`. The adapter knows only its worktree, so take the parent of its `toolDir` (`.nightaudit/tools`). Tests in `.nightaudit/worktrees/<name>` find it there by Node's normal lookup, so the repository does not change. Install in a staging directory and move the packages when complete; skip it when that version is there. Use the arguments of `ensureStryker` plus `--registry=https://registry.npmjs.org/`. Do not take version 5: it does not load in Jest.
- Python: `pip install "hypothesis>=6"` into the worktree's environment, as `installVenv` does. Set no exact version: new ones need Python 3.11.
- Files: `test/<path>/<name>.fuzz.test.<ext>` in the test directory, or next to the source when there is none; `tests/test_<name>_fuzz.py`. They must pass `isTestPath`.
- `fuzzPrompt({ files, adapter, library, maxFunctions, runs, seed, mustNeverBreak })` in `src/tirion/prompts.ts`, with `buildPrompt` and `COMMON_RULES`:
  - Write only the listed files. Take at most `maxFunctions` exported, pure functions among the changed lines: no I/O, time, randomness or network. If none fits, write nothing.
  - Allowed properties: no exception for input that the types allow, round trip, idempotence, bounds, documented behaviour. Never repeat the implementation.
  - fast-check: `import * as fc from "fast-check"` and `await fc.assert(fc.property(...), { seed, numRuns })`. Hypothesis: `@settings(max_examples=<runs>, deadline=None, derandomize=True, database=None)`.
  - Never edit a failing property to make it pass.

Tests, with fake package managers: defaults, unknown key and 0 rejected, the template parses; one install for two calls, none left after a failure; file names; the prompt has seed, run count, limit and rules.

Short entry in `docs/DECISIONS.md`.

Done when the checks pass and a run behaves as before, also with `fuzz.enabled: true`.

## T75 · Fuzzing in the pipeline
Kind: agent
Needs: T74
Verify: `timeout 1200 pnpm check`

Runs property tests for changed functions as the last job of the Fixer. Off by default, because a wrong property is a false alarm. Only a suspected bug from fuzzing may park a commit.

- `FixSource` gets `"fuzzer"`. Handle it wherever `src` names `"mutator"` or `"analyst"`: pull request text, report, drill checks. Add no Omega step; `FORMAT` stays 1.
- New `src/pipeline/fuzz.ts`: `fuzzChanges(job: FixJob): Promise<FixOutcome>`. `fixerStage` calls it after the other two, only when enabled, source lines changed and the mutator fix is no suspected bug. When disabled, no third entry is recorded.
- Limit: a second `Meter` with the smaller of `fuzz.minutesPerCommit` and what is left. Add its use to the commit's meter, also on an error.
- Steps: `prepareFuzz()`, then `askTirion` with `fuzzPrompt`. Take the seed from the SHA (`parseInt(sha.slice(0, 7), 16)`). Commit, then check that only the expected fuzz files changed. Run the suite and look only at tests in those files.
  - All pass: `none`, "N properties held". The file is not kept, as the repository lacks the library.
  - A test fails: run the suite again. Fails again: `suspected-bug` with the output, which has the counterexample. Passes: `none`, "not reproducible".
  - A failed test with an empty name (the file did not load): `none`.
  - No test from the files ran, other files changed, Tirion stopped, no budget left, or any error, also in the checkout's preparation: `none` with the reason, logged once. `fix()` in `fixer.ts` parks or throws then, so do not reuse it unchanged.
- The pull request is never merged. Its text says that the test needs fast-check or Hypothesis. If failures have a `command` field, leave it out here: the library is missing in a normal checkout.
- Report: one line per fuzzed commit with the reason. Without fuzzing, snapshots do not change.

Tests with `World`: passing; failing twice (one open pull request on `nightaudit/<sha>-fuzzer` with the counterexample); failing once; load failure; a changed source file; a failed installation; disabled; a kill and restart during the job.

README: "What it does", "Merge policies and guardrails", the `fuzz` rows (remove "not used yet") and "Limits". Short entry in `docs/DECISIONS.md`.

Done when the checks pass and fuzzing is still off by default.

## T76 · Required checks in the config
Kind: agent
Needs: T46
Verify: `timeout 1200 pnpm check`

Night Audit merges only when every check on a pull request passes. A repository with an unrelated failing workflow can therefore never merge. Let the owner name the checks that count.

- New root key `requiredChecks`: a list of check names, default `[]`, which means every check, as today. Add it to `src/config/schema.ts` (`ROOT_KEYS`, `textList` with minimum length 0), `src/init/templates.ts` (with a comment) and the README table.
- New pure function `relevantChecks(checks: PullRequestChecks, required: readonly string[]): PullRequestChecks`, used in `waitForChecks` in `src/pipeline/gatekeeper.ts`:
  - an empty list returns the checks unchanged;
  - otherwise only checks whose name is in the list count. Names are compared exactly;
  - all entries with a required name must pass, since a matrix can repeat a name;
  - a required check that GitHub does not show yet is **pending**, never passed. After the normal waiting time the commit is parked, and the reason names the missing checks;
  - keep `headSha` as it is.
- The name is that of the job, not of the workflow: for the workflow that `init` writes it is `test-and-scan`. Say this in the README.
- The SonarQube quality gate is still needed with every setting.
- If `src/pipeline/repair.ts` exists, only a failed required check may start a repair, and only those checks are described in its prompt. If `nightaudit doctor` warns about foreign failing workflows, its advice names this key.

Unit tests:
- config: default, a list, a value that is not a list, an empty name;
- `relevantChecks` as a table: empty list, foreign check failed, required check failed, required check missing, two entries with one name of which one failed, no checks at all;
- World: a failing foreign check with `requiredChecks: [test]` merges; the same without the key is parked; a missing required check is parked with its name in the reason, and is not merged; a failed gate still prevents the merge.

Docs: README "Configuration" and "Merge policies and guardrails"; `docs/FORKS.md` mentions the key as an alternative to disabling workflows; `docs/DECISIONS.md`.

Done when a foreign red workflow no longer prevents a merge for a repository that lists its own checks, and nothing changes for a repository that does not.

## T77 · Build evidence page
Kind: agent
Verify: `timeout 1200 pnpm check && grep -q '| T05 |' docs/EVIDENCE.md && grep -q 'Stopped by the quality gate' docs/EVIDENCE.md`

A page made from GitHub's own data that shows how Tirion built this repository under SonarQube checks and repaired what the gate stopped (known cases: T05 and T09).

- New `scripts/build-evidence.ts` (`pnpm evidence`) with exported pure functions `parseBuildLog(markdown)` and `renderEvidence(data)`, and `collectEvidence(gh, fetch)`. Use `ghCli()` and `Gh` from `src/git/github.ts`. One call at a time:
  - `gh repo view --json nameWithOwner`
  - `gh pr list --state all --limit 300 --json number,title,state,url,mergedAt,additions,deletions`. Do not add `commits` here: GitHub refuses the query. With 300 results, stop with an error: the list may be cut.
  - `gh pr view <n> --json commits`: use `oid` and `messageBody` (`Session: sess_...`) only
  - `gh api repos/<owner>/<repo>/commits/<sha>/check-runs`: `name`, `conclusion`, `html_url`, `completed_at`, `output.title`, `output.summary`. Only this has the history of every commit.
- Check names: `check` is CI, `SonarCloud Code Analysis` is the gate. For repeated names the latest counts. No such check (T01) reads `not set up yet`, never a pass.
- Failed condition: the link text after `Failed conditions` in `output.summary`, without URLs and images; if the pattern does not match, `see the pull request`.
- Gate of `main`: GET `https://sonarcloud.io/api/qualitygates/project_status?projectKey=...&branch=main`, without a token; read the key from `sonar-project.properties` at run time. On a problem write `could not be read` and go on.
- Page: one sentence of totals from the data; gate of `main` with the date; "Stopped by the quality gate" (ticket, commit, condition, repairing commit); table Ticket | Tirion session | Runs | Pull request | CI | Quality gate | Lines | Merged (UTC). Join by `/^(T\d+): /` in the title. List all other pull requests separately. If log and commit name different sessions, show both.
- No author names, e-mail addresses or SonarQube project key on the page; link to GitHub only.
- A gh error ends with exit code 1 and leaves the old file unchanged: write a temporary file next to it, then rename.

Tests with a fake `Gh` and `fetch`: a normal pull request; one whose first commit failed the gate; no gate check; no ticket id; different sessions; a gh error; no e-mail address in the output.

Run it once: `GH_HOST=github.com pnpm evidence`. It only reads. Done when `docs/EVIDENCE.md` is included and linked from README "AI tools used", `docs/SUBMISSION.md` and `docs/DEMO.md`, and `docs/DECISIONS.md` has an entry.

## T78 · Final docs
Kind: agent
Verify: `timeout 1200 pnpm check`

Some tickets may not be merged. The documents must describe exactly what is in `src/` now, no plans.

- First list what exists: commands in `src/cli/parser.ts`, config keys in `src/config/schema.ts`, directories in `src/`, scripts in `package.json`. `TICKETS.md` is a plan, not evidence. Take results and numbers only from `docs/ACCEPTANCE.md`, `docs/SPIKES.md`, `docs/FORKS.md` and `docs/BUILD_LOG.md`.
- `README.md`:
  - first screen: what it does, the fastest way to try it (demo and `npx` from GitHub, if they exist), a link to a real report
  - "The six agents": which of them can ask a model, what happens when it fails (fixed rules), and that the reviewer, if it exists, only advises and never blocks a merge
  - what Omega, Tirion and SonarQube each do, with the file that shows it; tracing with Future AGI
  - command and config tables, guardrails, report contents, replay disclosure
  - "Limits": remove what is solved now (such as parking being final); add new limits from `docs/DECISIONS.md`
  - "AI tools used": Tirion builds; the product itself can call Claude at run time through Omega; keep the other entries
- `docs/DEMO.md`: a video of at most 3 minutes with time, what to show, say and prepare. Every command must exist. Keep the recording rules: say that commits are replayed, say what is fake in the demo and drill, show cuts, no secrets on screen, a suspected bug only if a run found one.
- `docs/SUBMISSION.md`: update the checklist and the steps before the official run. Tick only what is proven; the 6-hour run and the video stay open. Link `docs/EVIDENCE.md` if it exists.
- Check the layout list in `AGENTS.md` against `src/`.
- Do not change `TICKETS.md`, `PLAN.md`, `docs/ROADMAP.md` or anything in `src/`. Do not write the SonarQube project key or organization yourself. If document and code disagree, the code is right.

Test: new `test/docs/readme.test.ts`, offline: every command of the parser and every config key (flattened from the result of `parseConfig` with the required keys) is in `README.md`; every relative link in README, DEMO and SUBMISSION points to an existing file. `COMMANDS` is already exported.

Done when the test passes, each claim in the three documents has a file or a recorded result behind it, and `docs/DECISIONS.md` has an entry.

## T79 · Clean up after a kill
Kind: agent
Needs: T78
Verify: `timeout 1200 pnpm check`

After `kill -9`, work that `run` started keeps going. Omega starts Tirion in its own process group (`runSpawnedCommand` in `node_modules/@future-agi/omega-core/dist/sandbox.js`, `detached` on Linux and macOS), and StrykerJS and mutmut run through `execFile` (`src/git/command.ts`). The restarted run then starts a second Tirion, and `withWorktree` (`src/git/worktree.ts`) removes the worktree that the old one still writes in. Temp folders from `src/adapters/shared.ts` (`nightaudit-*` under `os.tmpdir()`) are never removed after a kill, and `git worktree prune` is never run.

- New module `src/heartbeat/leftovers.ts` with `cleanLeftovers(deps): Promise<LeftoverReport>`, called by `run` (`src/cli/run.ts`) after it holds the ledger lock and before the first step. Only the process that holds the lock may clean, so a second `run` that exits because of the lock touches nothing.
- **Processes:** on Linux read `/proc/<pid>/cwd` (`fs.readlink`) for every pid in `/proc`; a process whose working directory is inside `<repo>/.nightaudit/worktrees/` or inside a `nightaudit-*` temp folder is a leftover. Never the current process or its parent. Send its process group `SIGTERM` (`process.kill(-pgid, ...)`; read the pgid from field 5 of `/proc/<pid>/stat`), wait up to 10 s, then `SIGKILL`. A pid that is gone, or `EPERM`, is skipped and logged. On macOS, where there is no `/proc`, skip this part and log one line saying so.
- **Temp folders:** remove `nightaudit-*` folders under `os.tmpdir()` older than one hour by `mtime`, and only those owned by the current user (`stat.uid === process.getuid()`).
- **Worktrees:** `git worktree prune` with the argument array of `src/git/command.ts`, then remove folders under `.nightaudit/worktrees/` that `git worktree list --porcelain` no longer knows.
- Log one line: `cleaned up after the last run: N processes, N temp folders, N worktrees`, or nothing when all are 0. Add the counts to the run log (`src/heartbeat/run-log.ts`).
- Inject the process table and the clock (an interface `ProcessTable { list(): Proc[]; kill(pgid, signal): void }`) so the unit tests use a fake. No real process is killed in a unit test.

Unit tests: a leftover Tirion in a worktree is killed with SIGTERM, then SIGKILL when it stays; the current process and a process outside the folders are never touched; a pid that vanishes between the listing and the kill; a young temp folder stays and an old one goes; a foreign user's folder stays; prune is called; macOS skips the process part.

Docs: README "The pull-the-plug drill" (one sentence: a restart first stops what the killed run left running); `docs/DECISIONS.md`.

Done when a restarted run after `kill -9` never has two Tirions or two StrykerJS runs on one commit, and leaves no stale temp folders or worktrees.

## T80 · A lost connection waits instead of parking
Kind: agent
Needs: T79
Verify: `timeout 1200 pnpm check`

A DNS drop in WSL of a few minutes parks a commit until a person runs `nightaudit retry --machine`. After Tirion's own three retries (`src/tirion/run.ts`), `classifyTirion` in `src/pipeline/failure.ts` returns `NEEDS_REPAIR` for `connection-lost`, which is not retried, and `recordFailure` in `src/pipeline/steps.ts` parks at once.

- In `classifyTirion`, `connection-lost` becomes a temporary failure of the machine, so the step-level waits in `src/pipeline/steps.ts` (1, 5, 15 minutes) apply before it parks. `interrupted` and a busy provider keep their behaviour. A refusal or a failure of the commit is never retried.
- At the start of `run`, after T79's cleanup: put each commit of **this night** (`src/report/night.ts`) that is parked for a machine reason back into the queue, **once per commit and night**. Reuse what `nightaudit retry --machine` does (`chooseMachineFailures` in `src/cli/retry.ts`): move the shared part into a function both call. Record it with a ledger effect keyed `${night}:${sha}:auto-retry`, so a second restart in the same night does not retry it again and nothing loops.
- Log `retrying 2 commits parked for a machine reason: abc1234, def5678`. The report counts them as retried (the field from T23/T27, if there is one; otherwise add `autoRetried` to the night's data and one line under "Commits parked").
- A commit parked with a suspected bug, a refusal, or a guardrail is never retried automatically.

Unit tests: a lost connection that comes back after the 1-minute wait finishes the step; one that never comes back parks after the last wait; a machine-parked commit is retried once at the next start, and not at a third start; a commit parked for its own reason stays parked; a machine-parked commit from the night before is not retried.

Docs: README "Limits" (parking after a lost connection no longer needs a person within the same night) and "Every night"; `docs/DECISIONS.md`.

Done when a network outage shorter than the step waits loses no commit, and a machine-parked commit gets exactly one automatic retry per night.

## T81 · Skipped checks are no pass
Kind: agent
Needs: T78
Verify: `timeout 1200 pnpm check`

`src/git/github.ts` counts `SKIPPED` and `NEUTRAL` as passed (`PASSED`), and `overallState` returns `passed` when nothing failed. A pull request whose CI jobs were all skipped by an `if:` therefore counts as green, and under `tests-only` it merges although no test ran.

- `overallState` returns `passed` only when at least one check concluded `SUCCESS`. When every check is `SKIPPED` or `NEUTRAL`, the new state is `"no-run"`; add it to `PullRequestChecks["state"]`.
- The Gatekeeper (`src/pipeline/gatekeeper.ts`) treats `no-run` like a missing check: it waits the normal time, then parks with the reason `CI ran no check: every check was skipped`. It never merges on `no-run`.
- `relevantChecks` (`src/pipeline/required-checks.ts`) keeps working: with `requiredChecks`, a required check that was skipped is `no-run` too, never passed.
- The SonarQube gate rule is unchanged.

Unit tests (table in `test/git/github.test.ts`): all success; success plus skipped; only skipped; only neutral; skipped plus failed (failed wins); pending plus skipped. A World test: a pull request with only skipped checks is parked, not merged, with that reason.

Docs: README "Merge policies and guardrails" (a merge needs at least one check that ran and passed); `docs/DECISIONS.md`.

Done when no pull request merges unless at least one CI check really ran and passed, as well as the quality gate.

## T82 · An interrupted Slack post does not fail the night
Kind: agent
Needs: T78
Verify: `timeout 1200 pnpm check`

When a kill lands while the Slack message is being posted, the effect stays `started`. Its lookup in `src/report/publish.ts` always throws ("an earlier try was interrupted ..."), so every later publish that night throws and `run` exits 1, which the schedule records as a failed night.

- The lookup no longer throws. It settles the effect as `{ posted: true, uncertain: true }` and logs `Slack: an earlier try was interrupted and may have posted; not sent again`. Never post twice: the rule stays that a missing message is better than two.
- `run` exits 0 in that case. The report's "Needs you" section (`src/report/needs.ts`) gets one line: `The Slack message may not have been posted; check the channel.`; the run log records it.
- Extend `SlackResult` with `uncertain?: boolean`. Keep `refusedPosts` as it is.

Unit tests: after a kill during the post, the next run exits 0 and posts nothing; a third run also exits 0 and posts nothing; the report shows the line; a normal post is unchanged; a webhook that answers with an error still exits 1 (that is not an interruption).

Docs: README "What you get in the morning" (one sentence); `docs/DECISIONS.md`.

Done when a kill during the Slack post can no longer turn the rest of the night red.

## T83 · A retried fix is pushed
Kind: agent
Needs: T78
Verify: `timeout 1200 pnpm check`

Effects survive a retry (`src/ledger/view.ts`). When `nightaudit retry` starts a commit again from the Fixer (`candidateOf` in `src/cli/retry.ts`), the Fixer makes a new commit, but the push effect `${sha}:${source}:push` in `src/pipeline/gatekeeper.ts` and the pull-request effect return the old head and the old pull request. Nothing pushes the new head, `waitForChecks` waits 30 minutes for checks on a commit GitHub never saw, and the commit is parked again.

- Put the short SHA of the fix's head in the push effect key: `${sha}:${source}:push:${shortSha(head)}` (and the same for `push-repair`). Keep reading the old key form, so a ledger written before this change still counts as pushed for its own head.
- When the branch on the remote has another head than `fix.head` (the `ls-remote` lookup that is already there), push with `--force-with-lease=refs/heads/<branch>:<remote head>`. Only branches named `nightaudit/*` may be force-pushed; assert this and throw otherwise.
- The pull-request effect stays one per branch: the existing pull request gets the new head through the push. Add a pull request comment `Night Audit retried this fix: new head abc1234.` through the existing comment effect, keyed with the new head.

Unit tests: retry from the Fixer pushes the new head with a lease and does not open a second pull request; a restart after the push does not push again; an old-format key still counts; a branch outside `nightaudit/` is refused; the lease is the head that `ls-remote` returned.

Docs: README section on `retry`; `docs/DECISIONS.md`.

Done when `nightaudit retry <sha>` after a parked fix pushes the new fix to the same pull request and the Gatekeeper judges the new head.

## T84 · Doctor checks WSL
Kind: agent
Needs: T78
Verify: `timeout 1200 pnpm check`

The official run happens in WSL2 on a laptop. WSL stops when Windows sleeps, and can stop when the last terminal closes. `nightaudit doctor` (`src/doctor/local.ts`) does not look at this.

- New check `wsl` in `src/doctor/local.ts`, shown only when `/proc/sys/kernel/osrelease` contains `microsoft` (case-insensitive). On other systems the check is not listed.
- With `--hours N` above 1, it is a **WARN** with the advice: keep a WSL terminal open for the whole run; switch off sleep on mains power (`powercfg /change standby-timeout-ac 0` in Windows); in `%UserProfile%\.wslconfig` do not set a short `vmIdleTimeout`. Without `--hours`, it is **OK** with the kernel version.
- If the file `/mnt/c/Users/<user>/.wslconfig` is readable and sets `vmIdleTimeout` below the hours asked for, the check is a **FAIL** naming the value. Find the Windows user through `$USERPROFILE` passed via `WSLENV` if present, otherwise skip that part. Never fail when `/mnt/c` is missing.
- Read files through injected functions so the tests need no WSL.

Unit tests: not WSL (no check); WSL without hours (OK); WSL with `--hours 7` (WARN with the advice); `.wslconfig` with `vmIdleTimeout=60000` and `--hours 7` (FAIL); a missing `/mnt/c`.

Docs: README "Doctor" and "Windows (WSL2)"; `docs/DECISIONS.md`.

Done when `nightaudit doctor --hours 7` in WSL tells the operator what keeps WSL alive for the night.

## T93 · Third demo fork: pathe
Kind: agent
Needs: T78
Verify: `timeout 1200 pnpm check && grep -q "unjs/pathe" scripts/setup-forks.sh && grep -q "pathe" scripts/reset-forks.sh && grep -q "pathe" docs/FORKS.md`

No live run has had a SonarQube issue to fix: ufo and humanize use the organisation's default profile "Sonar way core", and nothing in their remaining history raises an issue it checks. The operator searched upstream histories with the open-source SonarJS rules: in `unjs/pathe`, `1492827` (2 hits) and `55a21be` (4 hits) add regular expressions with super-linear runtime (rule `typescript:S8786`, which "Sonar way core" has; it is open on ufo's `src/parse.ts:181`). The 45 first-parent commits from `7534c0c` to upstream's tip `bc7477a` have 18 that touch `src/`, many of them fixes. Scripts and docs only.

- `scripts/setup-forks.sh`: add `setup unjs/pathe "${PATHE_FIX:-7534c0cba5c688c255d39b338847f7a99ca406d1}"`, so the fork's `main` starts at its parent `c885fe6adf89b7e54b445a219d54f7602ca92e84`. Same as ufo in every other way: SonarQube project `<organization>_pathe`, secret, `Night Audit CI` workflow, `nightaudit.yml` with `language: typescript`, `scope.include: ["src/**"]`, `merge: tests-only`, `agents.model: claude-plan`. Add a way to set up one fork only (`--only pathe`, as `reset-forks.sh` has), so ufo and humanize are not touched.
- pathe's own `test` script runs `pnpm lint` first. The CI workflow and the adapter must run Vitest directly (`vitest run`), as for ufo. If the Night Audit CI template would run `pnpm test`, write the command explicitly in pathe's setup commit.
- `scripts/reset-forks.sh`: `pathe_base="${PATHE_BASE:-c885fe6adf89b7e54b445a219d54f7602ca92e84}"`, a `case` entry, and `--only pathe`. Disable every workflow except `Night Audit CI`, as for the others.
- `docs/FORKS.md`: a row for pathe (filled in by the operator after the real setup: leave the CI and gate cells as `not set up yet`), the replay window (`nightaudit replay --upstream upstream/main --from 7534c0cba5c688c255d39b338847f7a99ca406d1 --count 45`), and why this fork exists, in two sentences: the two commits with S8786 and that the issues come from real upstream history. `docs/DEMO.md` and `README.md` "Replay mode disclosure": name the third fork.
- Tests: if `test/scripts/` has tests for these scripts, extend them for the new fork and `--only`; otherwise run `bash -n` on both scripts in a unit test.

Done when `scripts/setup-forks.sh --only pathe` and `scripts/reset-forks.sh --only pathe` exist for the operator to run, and the docs name the window and why.

## T85 · Honest labels in the report
Kind: agent
Needs: T78
Verify: `timeout 1200 pnpm check`

Two labels in the morning report say more than the data does.

1. **Bots are counted as AI agents.** `src/git/authorship.ts` treats every `[bot]` author as an agent, so Renovate and Dependabot updates appear as "agent-written" (the rehearsal report on ufo said "16 agent-written" for 16 dependency updates).
   - Replace `isAgentAuthored` with `authorKind(authorship): "agent" | "bot" | "human"`. `agent`: the coding agents in `AGENT_EMAILS` and `AGENT_NAMES` (Claude, Codex, Cursor, Aider, OpenHands, Copilot's coding agent, Devin, Jules and the others there). `bot`: any other `[bot]` name or address, such as `renovate[bot]`, `dependabot[bot]` or `github-actions[bot]`. A commit with a human author and an agent co-author is `agent`, as today.
   - `IntakeResult.agentAuthored` becomes `author: "agent" | "bot" | "human"` (`src/pipeline/types.ts`). Old ledger entries with `agentAuthored` are still read: `true` maps to `agent`.
   - Report (`src/report/content.ts`, `build.ts`, `trends.ts`, `card.ts`, `slack.ts`, `html.ts`): "31 commits (15 human, 16 bot)"; the "agent-written" count only counts `agent`. The commit list shows `(bot)`.
2. **Survivors are called "likely equivalent" without a verdict.** The report says every survivor that Tirion tried is likely equivalent "except those marked undecided". Say "likely equivalent" only for a survivor that the triage agent (`src/agents/triage.ts`) or the mutant memory (`src/agents/mutant-memory.ts`) called equivalent. Otherwise say "Tirion tried N times and could not kill it" and list it under "Needs you" only if it is on a `mustNeverBreak` path. Put the reason next to each survivor.

Unit tests: `authorKind` as a table (renovate, dependabot, github-actions, Claude Code co-author, Copilot agent, a person named Claude); reading an old ledger; the report lines for both labels; the Markdown snapshot.

Docs: README "What you get in the morning"; `docs/DECISIONS.md`.

Done when a report of dependency updates says "bot", not "agent-written", and "likely equivalent" appears only with a verdict behind it.

## T86 · The analyst shows which SonarQube tools it called
Kind: agent
Needs: T78
Verify: `timeout 1200 pnpm check`

The analyst brief (`src/agents/analyst-brief.ts`) may list test gaps and duplication as soon as the coverage or duplication tool was **offered** (DECISIONS T40: "whether the agent really called the tool is not checked"). A judge cannot see that SonarQube was read.

- In `wrap()` of `src/agents/sonar-tools.ts`, record every call: tool name, its MCP name (`remote`), whether it answered, and its duration. Return the record with the tools, for example `sonarTools(...)` returns `{ tools, calls(): SonarToolCall[] }`.
- In `checkBrief`/`writeBrief`, drop `testGaps` unless `sonar_coverage` was really called for that file, and duplication unless `sonar_duplication` was. Add `sonarCalls: SonarToolCall[]` to `AnalystBrief`.
- Show it:
  - In Tirion's prompt (`src/tirion/prompts.ts`, the advice section): one line `The analyst read SonarQube: show_rule (2), get_file_coverage_details (1).`
  - In the pull request body (`src/pipeline/pull-text.ts`): the same line under the analyst's advice.
  - In the report's evidence chain (`src/report/chain.ts`): `SonarQube MCP: 3 calls` per commit.
  - As attributes of the agent's trace through the existing trace sink.
- With `agents.model: none`, nothing changes.

Unit tests: a fake MCP; a brief whose model claims gaps without calling the tool loses them; one that called the tool keeps them; the counts in the prompt, the pull request body and the chain; a tool that threw is recorded as not answered.

Docs: README "The six agents" (one sentence); `docs/DECISIONS.md` (amend T40).

Done when every brief shows which SonarQube tools the agent really called, and claims that need a tool exist only when it was called.

## T87 · README says what the agents really are
Kind: agent
Needs: T85, T86
Verify: `timeout 1200 pnpm check && grep -q "six stages" README.md && grep -q "three agents" README.md`

The README overstates the agents, and a judge who reads the code will notice. Docs only, plus one test of the README if there is a docs test in `test/docs/`.

- Rename the section "The six agents" to "Six stages, three agents". Say plainly: Intake, Mutator, Gatekeeper and Reporter are fixed code; the Fixer runs Tirion; three Omega agents ask a model for advice: the analyst brief, the mutant triage and the reviewer. List what each may and may not decide, with the file. The decisions that matter (which lines may change, what merges) are fixed code, on purpose. Say why: the result must not depend on a prompt.
- Fix the sentence "The Fixer asks a model" (README line 35): the Fixer runs Tirion.
- Say that the agents are off unless `agents.model: claude-plan`, that `init` writes `none`, and that both demo forks set `claude-plan`.
- `docs/DECISIONS.md` T37 says agent traces go to Future AGI "with the prompts", while README "Traces" says events hold no prompts. Check `src/trace.ts` and make both say what the code does (content capture is off unless `OMEGA_FI_CAPTURE_CONTENT=1`, per `node_modules/@future-agi/omega-core/dist/futureagi-tracing.d.ts`).
- Update the table of contents and any link to the old anchor (`grep -rn "six-agents" README.md docs/`).

Done when the README names exactly three model agents, and README and DECISIONS agree on what a trace holds.

## T88 · Spans for SonarQube, Tirion and the gate in Omega traces
Kind: agent
Needs: T87
Verify: `timeout 1200 pnpm check`

The Omega trace shows the workflow steps and the agents, but not what happens inside a step. Omega has `withCustomSpan(name, attributes, fn)` (`node_modules/@future-agi/omega-core/dist/custom-spans.d.ts`). It records only "under the active agent run, tool or custom span", otherwise it just runs `fn`.

- **First, prove it records.** Write a unit test that runs `runBatch` (`src/pipeline/workflow.ts`) with an `InMemoryTraceSink` and a step that calls `withCustomSpan`, and checks that a `span.custom` event is in the sink. If it is not recorded inside a tool step, do not build the rest: write `withCustomSpan inside a workflow tool step: FAIL` with the reason in `docs/SPIKES.md` and `docs/DECISIONS.md`, and stop there.
- If it records, wrap these, each with JSON attributes (never a token, never file content):
  - `sonar.analysis` around `waitForAnalysis` and `newIssues` in `src/pipeline/analyst.ts`: `{ commit, issues, onTouchedLines }`.
  - `tirion.run` around each Tirion run in `src/pipeline/ask-tirion.ts`: `{ commit, purpose: "kill-mutants" | "fix-issues" | "repair", exitCode, outcome, sessionId }`.
  - `mutation.run` in `src/pipeline/mutator.ts`: `{ commit, tool: "stryker" | "mutmut", mutants, killed, survived }`.
  - `gate.check` around `waitForChecks` and the gate read in `src/pipeline/gatekeeper.ts`: `{ commit, pullRequest, ci, gate, failedConditions }`.
  - `merge.decision`: `{ commit, policy, merged, reason }`.
- In the README "Traces", show how the chain reads in a trace: SonarQube → analyst agent → Tirion → gate → merge. Say that with `FI_API_KEY` and `FI_SECRET_KEY` the same spans reach Future AGI, and that prompts go there only with `OMEGA_FI_CAPTURE_CONTENT=1`.
- Add `OMEGA_FI_CAPTURE_CONTENT` to the env list in `nightaudit doctor` output as informational (OK whether set or not).

Unit tests: the spike test above; each span is recorded with its attributes in the World test; no attribute contains the fake token; spans are skipped without error when no trace sink is set.

Done when one commit's trace shows the SonarQube read, the Tirion runs, the gate and the merge decision as spans under its workflow steps.

## T89 · An agent writes the repair brief after a failed gate
Kind: agent
Needs: T88
Verify: `timeout 1200 pnpm check`

When CI or the quality gate fails on a fix, `collectFailure` (`src/pipeline/gate-failure.ts`) gathers the failed checks, log excerpts and the gate's failed conditions, and fixed code turns them into Tirion's repair prompt (`src/pipeline/repair.ts`, `src/tirion/prompts.ts`). No agent reads them. The organisers' strongest shape is: Omega agents read SonarQube results and hand changes to Tirion.

- New `src/agents/repair-brief.ts`, built like `src/agents/analyst-brief.ts` and run through `askAgent` (`src/agents/run-agent.ts`): input is the `GateFailure`, the new SonarQube issues on the pull request (`sonar.newIssues({ pullRequest })`) and the diff stat. The agent may use the SonarQube MCP tools from `src/agents/sonar-tools.ts` (`show_rule` for each failed rule) with the call record of T86.
- Output, checked by fixed code: `{ cause: string (max 300 chars), steps: string[] (max 5), issueKeys: string[] }`. Keys that are not in the input are dropped, as in `checkBrief`. The brief is advice: the repair prompt keeps the fixed facts, and the brief is added as a section `Advice from the repair agent`. Without a model, or when the agent fails, the fixed prompt goes alone, as today.
- It counts against `agents.maxCallsPerCommit`.
- Show it: in the pull request comment that announces the repair, in the report's evidence chain (`repair brief: model` or `rules`), in the "Agents" table of the report (`src/report/agents.ts`), and as a span `agent.repair-brief` (T88).

Unit tests: a fake model that returns a valid brief, an invalid key, a too-long cause; no model; a model that times out; the prompt with and without the brief; the evidence chain line.

Docs: README "Six stages, three agents" becomes "four agents"; `docs/DECISIONS.md`.

Done when a red pull request goes back to Tirion with a brief that an Omega agent wrote from SonarQube's failed conditions, and the run does the same as today without a model.

## T90 · SonarQube confirms the fixes, and security hotspots
Kind: agent
Needs: T89
Verify: `timeout 1200 pnpm check`

Two SonarQube signals are missing. The report says "with a fix merged" but never asks SonarQube whether the issue is gone (README "What you get in the morning"), and security hotspots are not read at all.

- **Confirmation.** New `SonarClient.issueStates(keys: string[]): Promise<Map<string, "open" | "closed" | "unknown">>` in `src/sonar/client.ts`, through `GET api/issues/search` with `issues=<comma-separated keys>` and `ps=500` (confirmed in SonarQube Cloud's `api/webservices/list`; `statuses` is deprecated, read `issueStatus` or `resolution` from the reply). At the start of the Reporter, ask for every issue key with a fix merged **this night or the night before** that is not yet confirmed. Record the answer in the ledger (effect key `${night}:${key}:confirmed`) so it is asked once.
  - Report: "SonarQube issues: 3 found, 2 fixed and **confirmed closed by SonarQube**, 1 waiting". An issue still open after a merged fix goes to "Needs you" with its link.
- **Hotspots.** New `SonarClient.newHotspots(touched)` through `GET api/hotspots/search` with `projectKey`, `sinceLeakPeriod=true`, `status=TO_REVIEW` and `files` (the touched paths). This endpoint has no `branch` parameter on SonarQube Cloud, so it reads the main branch; call it only for `main`, never for a pull request. Keep only hotspots on touched lines (reuse `issuesOnTouchedLines` or its line logic).
  - Hotspots are **not** sent to Tirion to fix: they need a person's review. Put them under "Needs you" with `vulnerabilityProbability`, rule, file:line and link, and in the analyst brief's input as context.
- Fakes in `test/` for both endpoints with replies shaped like the real ones. No network.

Unit tests: confirm closed, still open, unknown key, asked once per night; hotspots on and off touched lines; the report lines; pagination stops at 500 keys per request.

Docs: README "What you get in the morning" and "Limits" (remove "not confirmed after merge"); `docs/DECISIONS.md`.

Done when the report says which fixes SonarQube itself confirmed closed, and lists new security hotspots on changed lines for a person to review.

## T91 · Workflow diagram and guardrails from Omega
Kind: agent
Needs: T90
Verify: `timeout 1200 pnpm check && grep -q "flowchart" README.md`

Two cheap, visible uses of Omega.

- **Diagram.** Omega's `workflowToMermaid(workflow, options)` (`node_modules/@future-agi/omega-core/dist/workflow-mermaid.d.ts`) draws a workflow as Mermaid text without running it. Split the workflow definition out of `runBatch` in `src/pipeline/workflow.ts` into `defineBatchWorkflow(shas)` so it can be drawn without a runner. New command `nightaudit workflow --diagram [--commits 2]` prints the Mermaid text for a batch of two example commits (`direction: "LR"`). Put its output in the README under "Every night", in a ```mermaid block, with the sentence "Generated by `nightaudit workflow --diagram` from the real workflow definition." A unit test checks that the README block equals the command's output, so it cannot go stale.
- **Guardrails.** Give the agents in `src/agents/run-agent.ts` (analyst brief, triage, reviewer, and the repair brief of T89) the Omega guardrail `{ id: "no-secrets", description: "No credentials in input or answer", severity: "block", builtin: "secrets" }` (`GuardrailPolicy` in `node_modules/@future-agi/omega-core/dist/types.d.ts`). A blocked run counts as the agent failing: the fixed rules decide, and the log says `guardrail no-secrets blocked the <agent> agent`. Count blocks in the "Agents" table of the report.

Unit tests: the diagram for two commits contains each stage once per commit and the reporter; the README test above; a fake model answer containing a fake token (`ghp_` followed by 36 letters) is blocked and the rules decide; a clean answer passes.

Docs: README "Every night" (the diagram) and "Six stages, ... agents" (the guardrail); `docs/DECISIONS.md`.

Done when the README shows the real workflow as a diagram that a test keeps current, and every agent runs with Omega's secrets guardrail.

## T92 · Evaluate the agents with Omega evals
Kind: agent
Needs: T91
Verify: `timeout 1200 pnpm check`

Future AGI builds evaluation tools, and Omega has `EvalRunner` (`node_modules/@future-agi/omega-core/dist/evals.d.ts`: `new EvalRunner({ runtime, agent, judgeProvider })`, `run(suite, { repeats })`, judges such as `output.contains`, `output.regex`, `tool.called`, `model.judge`). Night Audit's agents are not evaluated.

- New folder `evals/` with two suites as JSON (`EvalSuite`): `triage.json`, at least 6 cases of surviving mutants with the expected verdict (`breaks` or `equivalent`; take real ones from `test/fixtures` and from the ufo rehearsal survivor in `docs/ACCEPTANCE.md`), and `reviewer.json`, at least 6 cases of a Tirion change, of which 3 weaken a test (removed assertion, `expect(true)`, a skipped test) and must be objected to. Judges: `output.regex` on the verdict; for the analyst cases where a tool must be called, `tool.called`.
- New script `scripts/eval-agents.ts` and `pnpm eval:agents`: runs both suites with the Claude plan model of `src/agents/claude-model.ts`, `repeats: 3`, and writes `docs/EVALS.md`: score per suite, pass rate per case, date, model. It uses the plan, so it runs only with `NIGHTAUDIT_LIVE=1`, never in `pnpm check`.
- A unit test runs both suites with a fake `ModelProvider` that answers correctly, and one that answers wrongly, and checks the scores; and that both JSON files pass `assertEvalSuite`.

Docs: README new short section "Evaluating the agents" with the command and a link to `docs/EVALS.md`; `docs/DECISIONS.md`. `docs/EVALS.md` starts with "Not run yet" until the operator runs it.

Done when `pnpm eval:agents` scores the triage and reviewer agents on fixed cases and writes the result to `docs/EVALS.md`.

## T94 · A run log a judge can read in ten seconds
Kind: agent
Needs: T92
Verify: `timeout 1200 pnpm check`

The run log is the qualification evidence for 6 unattended hours. `renderRunLog` in `src/heartbeat/run-log.ts` writes one table row per step: a night of 44 commits gives about 270 rows, most of them 0-second steps of commits without code in scope, and the total time of the run is not stated anywhere.

- First line after the title, in bold: `**Ran for X h Y min**, from <first beat> to <last beat>: N restarts after an interruption, M gaps longer than 3 min.` Times with `localTime`, span with `duration` (`src/heartbeat/format.ts`). It uses the beats of the night only, the same ones as `readTimeline`. No beats: "No heartbeat".
- In the "Steps" table, consecutive steps that each took under 10 s and ended `done` collapse into one row: Started of the first, Ended of the last, Took the sum, Step `N quick steps (abc1234, def5678, …)` with the short SHAs of the commits involved (at most 5, then `+K more`), Result `done`. A single quick step stays its own row. A step that took 10 s or more, or did not end `done`, is never collapsed and breaks a run of quick steps.
- Nothing else in the run log changes: the summary lines that exist stay, so do the "Run" and "Agents" sections.
- Unit tests with fixed beats and ledger entries: the headline with and without restarts and gaps; 6 quick steps of 3 commits become one row; a slow step between quick ones splits them; a parked step is never collapsed; more than 5 commits gives `+K more`.

Docs: README section "What you get in the morning", the run log part: one sentence on the headline and the collapsed rows; a line in `docs/DECISIONS.md`.

Done when a run log opens with how long the run lasted, and a night of mostly empty commits has a short Steps table.

## T95 · The run keeps the machine awake
Kind: agent
Needs: T94
Verify: `timeout 1200 pnpm check`

An unattended run on a laptop stops when the machine sleeps. `doctor` (`src/doctor/local.ts`, `wslCheck`) only warns. The operator script proved that this works in WSL: `powershell.exe -NoProfile -NonInteractive -Command <script>` where the script loads `SetThreadExecutionState` from `kernel32.dll` with `Add-Type -MemberDefinition` and calls it with `1` (ES_SYSTEM_REQUIRED, resets the idle timer) every 30 s until a deadline; the call returns the previous state, non-zero on success.

- New `src/heartbeat/keep-awake.ts`: `startKeepAwake({ until, platform, probes })` returns `{ method: "windows" | "caffeinate" | "systemd-inhibit" | "none", stop(): void }`. Choice: in WSL (`/proc/sys/kernel/osrelease` contains `microsoft`, as `wslChecks` already reads it) and `powershell.exe` on `PATH`: the PowerShell loop above, whose deadline is `until` plus 10 minutes, so it ends by itself even after a `kill -9`. On macOS: `caffeinate -i -w <pid of the run>`. On other Linux with `systemd-inhibit` on `PATH`: `systemd-inhibit --what=sleep:idle --why="Night Audit run" --mode=block sleep <seconds until until>`. Else `none`. Children are spawned with argument arrays and `detached: false`; `stop()` kills them and never throws. Spawning that fails gives `none`, never an error: the run is worth more than staying awake.
- New config key `keepAwake: true` (default true) in `src/config/schema.ts` and the `init` template (`src/init/templates.ts`), comment `# keep the machine from sleeping while a run with --hours is active`.
- `src/cli/run.ts`: with `--hours` and `keepAwake: true`, start it right after the planned end is known (`planLimit`/`newLimit`) with `until` = the planned end, and stop it in a `finally` around `withHeartbeat`. Log one line: `keeping the machine awake until HH:MM (windows)`, or `could not keep the machine awake: no tool found`. Without `--hours`, do nothing.
- The run log gets one summary line: `- Kept the machine awake: windows` (or `no: no tool found`, or `off in nightaudit.yml`). Record the method on the `start` beat (`src/heartbeat/beats.ts`, optional field `awake`), so it survives a restart.
- `doctor`'s `wsl` warning text says that `run --hours` keeps Windows awake unless `keepAwake: false`, but a closed lid still puts it to sleep.
- Unit tests with fake probes and a fake spawn: each platform chooses the right command and arguments; a spawn error gives `none`; `stop()` after a dead child does not throw; run without `--hours` starts nothing; the run log line. No real `powershell.exe`, `caffeinate` or `systemd-inhibit` in tests.

Docs: README sections "Every night" and "Windows (WSL2)": what `keepAwake` does and its limit (a closed lid); `docs/DECISIONS.md`.

Done when `nightaudit run --hours N` keeps the machine awake until its planned end on WSL, macOS and Linux with systemd, and says so in its output and the run log.

## T96 · The reviewer setting says what it does
Kind: agent
Needs: T95
Verify: `timeout 1200 pnpm check && ! grep -rn "not used yet" src/init README.md`

`src/init/templates.ts` writes `review: true # not used yet` under `agents`, but the reviewer is used: `src/cli/run.ts` creates it when `config.agents.review` is true. Every fork's `nightaudit.yml` shows the wrong comment to a judge.

- Change the comment to `# a second agent reviews Tirion's change before the pull request; advises, never blocks`.
- Check every other comment of the generated `nightaudit.yml` against the code that reads that key (`src/config/schema.ts` and its users). Fix any other comment that says less or more than the code does, and list what changed in `docs/DECISIONS.md`.
- Update the test of the template, and the README section "Configuration" if it shows the same comment.

Done when the generated `nightaudit.yml` has no comment that contradicts the code.

## T97 · Reports say what made them
Kind: agent
Needs: T96
Verify: `timeout 1200 pnpm check`

A report or run log that is shown as evidence does not say which version of Night Audit, Tirion, Omega or which model made it.

- New `src/report/provenance.ts`: `readProvenance(probes)` returns `{ nightAudit, commit?, tirion?, omega, model }`. `nightAudit` from this package's `package.json` (as `src/cli/main.ts` reads it); `commit` from `git rev-parse --short HEAD` in this package's folder, only when it is a git checkout; `tirion` from `tirion --version`, first line (prints e.g. `tirion 0.5.0.983+a793bae22837`); `omega` from `node_modules/@future-agi/omega-core/package.json` resolved with `createRequire(import.meta.url)`; `model` from `agents.model` and `agents.claudeModel` (e.g. `claude-plan (sonnet)`, or `none`). Each child process uses an argument array and a 5 s timeout. Anything that cannot be read is left out, never an error. Read once per run.
- `formatProvenance(p)` gives one line: `Night Audit 0.1.0 (abc1234) · Tirion 0.5.0.983 · Omega 1.4.0 · agents: claude-plan (sonnet)`.
- That line is the last line of the Markdown report (`src/report/markdown.ts`), in the footer of the HTML page (`src/report/html.ts`) and the last line of the run log (`src/heartbeat/run-log.ts`), in small print. Not in Slack. Reports rebuilt with `nightaudit report` use the versions at rebuild time and say so: `(rebuilt)`.
- Unit tests with fake probes: all parts; no git checkout; `tirion` missing; the line in Markdown, HTML and the run log; no child process without a timeout.

Docs: README section "What you get in the morning", one sentence; `docs/DECISIONS.md`.

Done when every report and run log ends with the versions of Night Audit, Tirion, Omega and the model that made it.

## T98 · Tool caches never go into a fix
Kind: agent
Needs: T97
Verify: `timeout 1200 pnpm check`

In the pathe run of Dec 20, two CI repairs were parked with "Tirion changed files that are not tests: .pnpm-store/v11/index.db" (pathe PRs #5 and #6, repair commits `73b3e6e` and `041c451`). Tirion ran pnpm in the worktree during the repair, pnpm created its store there, and `FixCheckout.commit` in `src/pipeline/fix-checkout.ts` added it, because it adds every untracked file that was not there right after `prepare`. The fork's `.gitignore` does not list `.pnpm-store/`, and neither does ufo's.

- In `src/pipeline/fix-checkout.ts`, `commit` never adds an untracked file under a tool cache directory, at any depth: `.pnpm-store/`, `node_modules/`, `.npm/`, `.yarn/cache/`, `.yarn/unplugged/`, `.stryker-tmp/`, `coverage/`, `__pycache__/`, `.pytest_cache/`, `.mypy_cache/`, `.venv/`, `.mutmut-cache`. Keep the list in one exported constant with a comment on why, and match by path segment: `src/coverage.ts` is not a cache, `coverage/lcov.info` is.
- A file that is already tracked is not affected: `add --update` stays as it is.
- The skipped paths are logged once per commit, as one line with at most 5 paths and `+N more`.
- Unit tests with a fake `Git`: a new `.pnpm-store/v11/index.db` and a new test file, where only the test file is committed; a nested `packages/a/node_modules/x/index.js` skipped; `src/coverage.ts` committed; a commit with only cache files changes nothing and returns the old head, so the repair reports "Tirion changed nothing".

Docs: `docs/DECISIONS.md`, two sentences: what happened on pathe and why caches are skipped rather than left to each repository's `.gitignore`.

Done when a CI repair in which Tirion runs pnpm, npm or pytest commits only the files of the fix.

## T99 · The analyst reads coverage again
Kind: agent
Needs: T98
Verify: `timeout 1200 pnpm check`

In the official run (ufo, Dec 21) every call of the analyst's `sonar_coverage` tool failed: "Tool (get_file_coverage_details) input validation failed: ... property 'from' is not defined in the schema and the schema does not allow additional properties, ... property 'to' ...". `src/agents/sonar-tools.ts` adds `from` and `to` (`changedSpan`) to the request. The live input schema of `get_file_coverage_details` is `{ key: string (required), branch?: string, pullRequest?: string }` with `additionalProperties: false`, read from `tools/list` of https://api.sonarcloud.io/mcp on Dec 21. A call with only `key` and `branch` works and returns JSON text like:

```json
{ "fileKey": "ishaan2053_ufo:src/utils.ts", "filePath": "src/utils.ts",
  "summary": { "totalLines": 776, "coverableLines": 184, "coveredLines": 182, "uncoveredLines": 2,
               "lineCoveragePercent": 98.9, "totalConditions": 160, "coveredConditions": 152,
               "uncoveredConditions": 8, "branchCoveragePercent": 95.0 },
  "uncoveredLines": [ { "lineNumber": 645 }, { "lineNumber": 657 } ],
  "partiallyConditionalLines": [ { "lineNumber": 199, "totalConditions": 2, "coveredConditions": 1, "uncoveredConditions": 1 } ] }
```

- The request is `{ key, branch }` only. Remove `changedSpan`.
- The tool keeps the answer about the changed lines: parse the text as JSON and return a short text with the file's summary (line and branch coverage in percent) and only the uncovered lines and partly covered lines inside the commit's changed ranges of that file (`FileRanges.ranges`), with their numbers; then "N other uncovered lines outside the change" when there are any. When the text is not JSON of this shape, return it as it is (cut as now). Never throw on an unexpected shape.
- The other three tools are unchanged; check their requests against the schemas: `show_rule {key}`, `get_duplications {key, branch?, pullRequest?}`, `search_sonar_issues_in_projects {projectKeys?, branch?, impactSoftwareQualities?, pageSize?, ...}` all with `additionalProperties: false`.
- Unit tests with a fake MCP: the request has no `from` or `to`; the answer above with a change at lines 640-650 lists 645 and 644 (partly) but not 657 or 199, and says 1 other uncovered line; a change with no uncovered line says so; non-JSON text is passed on; an `isError` result still throws as now.

Docs: `docs/DECISIONS.md`, two sentences (the schema and why the filtering is done on our side); the official run's open point in `docs/ACCEPTANCE.md` stays until a live run shows it.

Done when `sonar_coverage` sends only the fields the server accepts and answers with the coverage of the changed lines.

## T100 · Tirion knows which test tools are refused
Kind: agent
Needs: T99
Verify: `timeout 1200 pnpm check`

On pathe (Dec 20) two good test fixes were parked with "Tirion changed existing tests: test/path.test.ts: vi.stubGlobal("process", undefined);". Tirion had only added a new `describe` block, but used `vi.stubGlobal`, which `src/pipeline/test-rules.ts` refuses in added lines (`forbidden` of `SCRIPT`: skips, `.only`, `vi.mock`/`jest.mock`, `doMock`, `stubGlobal`, early `return`, `if (false)`; for Python: `pytest.skip`, `xfail`, `pytestmark`, ...). The prompts in `src/tirion/prompts.ts` never say so, and the reason names the wrong rule.

- `src/tirion/prompts.ts`: the shared test rules say, per language, which constructs are refused in new test lines, generated from the same `forbidden` list (export a short human description next to each pattern, e.g. `vi.mock or jest.mock`, `vi.stubGlobal`), and what to do instead in one sentence: "To test code that reads `process` or another global at import time, set the property with `Object.defineProperty` and restore it in `finally`." Keep it short: one line per language.
- `src/pipeline/test-rules.ts`: a refused construct in an added line gets its own reason: `Tirion used vi.stubGlobal, which new tests may not use: test/path.test.ts: <line>`. "Tirion changed existing tests" stays for removed or changed lines. When both happen, both are listed. `describeTestProblems` keeps its limit of listed lines.
- The repair prompt that follows a refusal (if any) names the refused construct.
- Unit tests: the prompt lists the refused constructs for TypeScript and Python; an added `vi.stubGlobal` line gives the new reason; a removed line still gives "changed existing tests"; both together; the patterns and their descriptions have the same length.

Docs: `docs/DECISIONS.md`, one sentence.

Done when Tirion is told the refused test constructs before it writes tests, and a refusal names the construct.

## T101 · Replay refuses a start commit the repository does not have
Kind: agent
Needs: T100
Verify: `timeout 1200 pnpm check`

`nightaudit replay --from <sha>` feeds the commits after `<sha>`, so `<sha>` itself must already be in the repository. On pathe (Dec 20) the replay was started with `--from 7534c0c` while `main` was at its parent `c885fe6`: `7534c0c` was never applied, upstream's own tests failed 40 commits later, `main` turned red and SonarQube stopped analysing. Nothing warned.

- In `src/replay/source.ts` (`listUpstream`), when no commit of this source has been replayed yet (the replay ledger has no `<sha>:replay` key for it), check that the start commit is in `main`: it is an ancestor of `main` (`git merge-base --is-ancestor`), or `main` has a cherry-pick of it (`findCherryPick` in `src/git/cherry-pick.ts`). If neither, fail before any push with: `main does not contain <short from>. --from names the last upstream commit that is already in main; the commits after it are replayed. Did you mean <short parent>, its parent?` (the parent only when the parent is in `main`). `replay --plan` prints the same line as a warning and still prints the plan.
- A later replay with the saved source is not checked again.
- Unit tests with a real temporary git repository (as the other replay tests do): `--from` = an ancestor passes; `--from` = a commit not in main fails with the parent suggested; a cherry-picked start commit passes; `--plan` warns; a second replay is not checked.

Docs: `README.md` "Replay mode disclosure", one sentence on what `--from` means; `docs/DECISIONS.md`.

Done when a replay whose start commit is missing from `main` stops at once and names the commit it probably meant.

## T102 · The timeout test does not depend on the machine's speed
Kind: agent
Needs: T101
Verify: `timeout 1200 pnpm check && for i in 1 2 3; do timeout 300 pnpm exec vitest run test/adapters/python.test.ts || exit 1; done`

During the build of T101, `pnpm check` failed once on a busy machine: `test/adapters/python.test.ts > mutate > fails when the time is up` got `promise resolved "{ status: 'tested', … }" instead of rejecting`. The test sets `FAKE_MUTMUT=["hang"]` and `timeoutMs: 1500` and expects "timed out". It passed on the next run.

- Find why the call can resolve with `status: 'tested'` when the fake hangs (for example: the budget is spent before the fake mutmut starts and that path does not count as a timeout, or the hang starts too late). Fix the cause in the adapter if the adapter is wrong (a call whose time is up must always reject with "timed out", whichever step used the time), otherwise in the test.
- The test must not rely on wall-clock speed: give the deadline a value that cannot be met by the hanging step whatever the machine's load, or inject the clock or timer the adapter already uses, as other adapter tests do.
- Look for the same pattern in the other tests with `timeoutMs` under 5 s (`grep -rn "timeoutMs: [0-9]\{3,4\}\b" test`) and fix those that have it.
- Note the cause in `docs/DECISIONS.md`, one sentence.

Done when the timeout tests pass under load and a call whose time is up always rejects.

## T103 · A morning card worth sharing
Kind: agent
Needs: T102
Verify: `timeout 1200 pnpm check`

The card (`src/report/card.ts`, 1200x630, also posted to Slack as a picture) repeats itself and says little. On the official run it showed the title, "Night of 2026-12-20", the headline "Nothing needs you. 54 commits audited, 5 fixes merged, 14 test gaps closed.", then four tiles that repeat those numbers ("54 commits audited, 23 bot"; "61 of 76 mutants killed, 14 more by new tests"; "5 fixes merged"; "0 suspected bugs, 0 PRs waiting, 0 parked") and the pitch line. It does not say which repository was audited. The Slack message then repeats the headline and a facts block under the picture.

New card, same size and fonts (`CARD_FONT`), pure SVG as now:

- **Top:** the repository as `owner/name` (from the `origin` remote URL; the folder name when there is none; add it to what the report is built from, never a token or URL), and under it in small muted text `Night of 2026-12-20`, plus ` · ran 8 h 0 min` when the run's length is known to the report (only then).
- **Status, one pill:** green `Nothing needs you` when no suspected bug, no pull request waiting and nothing parked; otherwise amber `N things need you` (their sum, singular when 1). Nothing else on the card is green or amber.
- **One hero number:** the share of mutants the tests catch, before and after the night: before = killed / generated, after = (killed + killedByNewTests) / generated, as whole percent: `80% → 99%` large, with the label `of mutants caught by the tests` and a thin bar under it that shows both values (after in the accent colour, before as a muted mark). When no mutant was generated, show the number of commits audited instead (`54 commits audited`).
- **One row of three small facts, no boxes:** `54 commits audited`, `5 test PRs merged` (merged pull requests), `0 SonarQube issues open` (issues found and not fixed). Value bold, label muted, same baseline.
- **Removed:** the headline sentence, the four tiles, the author breakdown, the pitch line, every zero that is not one of the facts above.
- **Look:** dark background (one flat colour or a very soft gradient), one accent colour for the hero and its bar, generous margins (at least 64 px), at most three font sizes plus the hero, nothing closer than 24 px to the edge. Text never overflows: wrap or shorten with an ellipsis as now. A quiet night: repository, date, and `Nothing merged. Nothing to audit.` in muted text, nothing else.
- **Slack** (`src/report/slack.ts`): when the picture is attached, the message is the header, the picture, the "needs you" list only when it is not empty, and one context line with the time and the link. The headline section and the facts block are sent only when there is no picture (the text fallback stays as it is).
- The HTML page (`src/report/html.ts`) uses the new card at its top in place of what it shows now, if it shows the old tiles; the Markdown report keeps its table.
- Unit tests: the SVG of the official run's numbers contains the repository, `80% → 99%`, the three facts and no pitch line; the pill text and colour for 0, 1 and 3 things; no mutants; a quiet night; a long repository name is shortened; the Slack message with and without a picture; the run length shown only when known. Update the snapshot or golden files the tests use.

Docs: README section "What you get in the morning": replace the description of the card (keep it short); `docs/DECISIONS.md`, two sentences on why the card shows one number.

Done when the card names the repository, says in one pill whether anything needs a person, shows the night's change in mutants caught as its one large number, and the Slack message does not repeat it in text.

## T104 · A README a judge reads in one screen
Kind: agent
Needs: T103
Verify: `timeout 1200 pnpm check && test $(sed -n '1,/^## /p' README.md | wc -l) -le 70 && test $(wc -l < README.md) -le 400`

`README.md` has 825 lines. A stranger has to scroll far to learn what it is, whether it works and how to try it.

- **First screen, at most 70 lines up to the first `##` heading:** the name and the one-sentence pitch; the card of the official run (`reports/2026-12-20.png`, relative link); three proof lines with links: the 8-hour run log (`reports/runlog-2026-12-20.md`), the 5 merged test pull requests on the ufo fork (https://github.com/Ishaan2053/ufo/pulls?q=is%3Apr+is%3Amerged), and the SonarQube project with its passed quality gate; "Try it" with the `npx github:Ishaan2053/night-audit demo` command and one sentence on what is real and what is canned; then a short table of contents.
- **The rest:** keep "Six stages, four agents" (shortened), "Install", "Quick start", "Merge policies and guardrails", "What you get in the morning", "Replay mode disclosure" and "AI tools used" in the README, each shortened to what a user needs. Move the long reference parts (configuration keys, doctor checks, every-night details, traces, evaluating the agents, the drill, Windows, limits, auditing this repository, development) into `docs/GUIDE.md` with the same headings, and link to each from the README. Move, do not drop: every fact in the old README is in one of the two files afterwards, unless it said the same thing twice.
- Fix every link to a README heading that moved: `grep -rn "README.md#" docs src scripts *.md` and the links inside both files.
- "AI tools used" stays accurate (Tirion builds; Omega; Claude at run time; Claude Code as operator).
- No numbers that are not in `docs/ACCEPTANCE.md` or the reports.

Docs: this is the docs change; add one line to `docs/DECISIONS.md`.

Done when the README's first screen says what Night Audit is, shows the official run's card and proof, and how to try it, and the reference lives in `docs/GUIDE.md` with no broken links.

## T105 · The card says what made it, and counts only new issues
Kind: agent
Needs: T104
Verify: `timeout 1200 pnpm check`

Two details of T103's card (`src/report/card.ts`), seen on the official run's card:

- The card no longer names Night Audit, so a shared picture does not say what made it. Add `Night Audit` in small
  muted text at the bottom right, on the baseline of the row of three facts or below it (at least 24 px from the
  edges, never overlapping a fact; on a quiet night too). Text only, no logo.
- The third fact reads `0 SonarQube issues open`, but it counts the night's issues on new code that were found and
  not fixed; the ufo project itself has an older issue open, so the card reads as wrong next to SonarQube's page.
  Label it `new SonarQube issue(s) left` (singular for 1), and check the same wording in the HTML page and Slack
  text if they use this fact.
- The Markdown report's image alt text (`src/report/markdown.ts`, `alt`) still repeats the headline; make it
  describe the card: repository, night, the status, and the before → after share of mutants caught when there is one.
- Unit tests: the name on the card, also on a quiet night; the new label, singular and plural; the alt text.
  Update the snapshots.

Done when the card names Night Audit, its SonarQube fact counts only new issues and says so, and the alt text
describes the card.

## T106 · The analyst gets coverage from code, not from a choice
Kind: agent
Needs: T105
Verify: `timeout 1200 pnpm check`

In the check after T99 (pathe, Dec 21) the coverage tool worked, but the Analyst's agent did not always call it and then
wrote that it could not: `bc3fcc7`'s brief says "Coverage and duplication tools were unavailable" after no tool call
at all, and `7ff5b70`'s says "I couldn't get coverage data" after calling only `sonar_duplication`. Both claims are
false and end up in the morning report. The four tools were offered on every turn (trace `toolCount: 4`).

- In `src/agents/analyst-brief.ts` (`writeBrief`), after `connectSonar` and before asking the agent, code reads the
  coverage of each changed file itself, through the same `sonar_coverage` tool of `src/agents/sonar-tools.ts`, so
  that each read is recorded in `calls()` as now (and `wasAnswered`, `describeSonarCalls` and the report keep
  working). At most 5 files, the files with the most changed lines first; the reads run in parallel and each
  has the tool's existing timeout. Export from `sonar-tools.ts` what is needed to run one tool from code; do not
  duplicate the request or the filtering of T99.
- The agent's input gets the results as data: `coverage: [{ path, text }]` for answered reads, and
  `{ path, failed: "<short reason>" }` for failed ones; files over the limit are listed as `not read`. When there is no
  SonarQube connection, the input says so once, with the reason that `connectSonar` already has.
- The agent no longer gets the coverage tool; the duplication, rule and security tools stay as they are. With no tool
  left, `maxTurns` is 1 as today.
- Instructions: `testGaps` come from the given coverage only; when a file's coverage is `failed` or `not read`, the
  summary may say so for that file. Add: "Never say that a tool or data was unavailable unless the data above says so."
- `checkBrief` keeps dropping test gaps of files without an answered coverage read.
- Unit tests with a fake MCP and a fake agent: the coverage of two changed files is read before the agent is asked
  and recorded as calls; a failed read reaches the input as `failed`; a sixth file is `not read`; the agent's tools
  do not include `sonar_coverage`; no connection means no reads and one line in the input; test gaps of a file whose
  read failed are dropped.

Docs: `docs/DECISIONS.md`, two sentences: why coverage is read by code (the pathe check) and why the other tools stay
the agent's choice.

Done when every brief is written with the coverage of its changed files already in hand, read by code, and the agent
cannot claim it was unavailable when it was not.

## T107 · Unfinished Tirion work is judged by our own checks
Kind: agent
Needs: T106
Verify: `timeout 1200 pnpm check`

In the pathe scene of Dec 22 no SonarQube fix pull request was opened, for two reasons:

- `1f7598d`: Tirion fixed both `typescript:S8786` issues and all tests passed, but `tsc` already failed on that repository
  before the change. Tirion counts its own failing check, so the run ended with outcome `incomplete`, reason
  `recovery_exhausted`, and `src/pipeline/fix-issues.ts` threw the finished fix away without looking at it.
- `eed6760`: Tirion fixed four issues and also added tests, because the analyst's notes said "add tests there". The guard
  of `checkIssueFix` then refused the fix: "Tirion changed more than the allowed lines: test/glob.spec.ts".

Part 1, unfinished work:

- In `src/tirion/run.ts`, a result with outcome `incomplete` and reason `recovery_exhausted` (exit `failed`, no
  `permission_fail`, no `budget_cap`) is parked with a new `TirionParkReason`, `"unverified"`: Tirion ended its turn, and
  only a check that it chose itself still failed. Every other outcome keeps its reason.
- `src/pipeline/fix-issues.ts`, `src/pipeline/kill-mutants.ts` and `src/pipeline/repair.ts`: a run parked as `unverified`
  goes on like a done run: commit, then the same checks as always (`checkIssueFix`, `checkNewTests`, `checkReadyFix`).
  Put the decision in one shared helper. The checks are not loosened. When the run left no change, the result is parked
  with Tirion's reason, as today.
- When such a fix is accepted, log one line that Tirion's own check had failed and that Night Audit's checks passed.

Part 2, SonarQube fixes leave tests alone:

- In `src/tirion/prompts.ts`, `ISSUE_RULES` says first: "Change source files only. Never add or change a test file, even
  when the notes ask for it." It no longer carries the rules on how to write test lines, which contradict that. It
  keeps the rules on configuration, commits, questions, network and data. A repair of a SonarQube fix uses the same
  rules. `MUTANT_RULES` stays as it is.
- In `src/agents/analyst-brief.ts`, the instructions say that `summary` and `approach` never ask for tests, because
  another job writes them; missing tests belong only in `testGaps`. `issueNotes` in `prompts.ts` does not show test gaps.

Unit tests with fakes: an `unverified` run with a good change becomes `ready`, for issues and for mutants; one with a
change outside the allowed lines is parked by the guard; one without a change is parked with Tirion's reason;
`permission_fail`, `step_limit` and a plain failure are still parked without a commit; the prompt for issues holds the
new rule and no rule on test lines.

Docs: `docs/DECISIONS.md`, at most four sentences.

Done when both fixes of the pathe scene would have reached Night Audit's own checks.

## T108 · The cleanup after a crash finds Tirion itself
Kind: agent
Needs: T107
Verify: `timeout 1200 pnpm check`

`src/heartbeat/leftovers.ts` (T79) finds the processes of a killed run by their working directory. Tirion hides its own:
`readlink /proc/<pid>/cwd` fails for the `tirion` process of the same user, while `/proc/<pid>/cmdline` and `/proc/<pid>/stat`
can be read. `readProc` drops such a process, so after a `kill -9` of the run the old Tirion can go on beside the new one.
Its telemetry child shows a directory, but it has a process group of its own.

- `readProc` keeps a process whose working directory cannot be read: `cwd` is then undefined, and `Proc` gets `args`, the
  arguments from `/proc/<pid>/cmdline` split at the NUL bytes. A process whose `stat` or `cmdline` cannot be read is
  still skipped.
- A process also counts as a leftover when one of its arguments is `@` followed by a path inside this repository's
  `.nightaudit/prompts/` (the real path, as in `leftoverTest`) and the argument before it is `--prompt`. Share the
  folder name with `src/pipeline/ask-tirion.ts` instead of writing it twice.
- The rules on this process, its parent, its process group and groups <= 1 stay the same. `waitForGroups` must also see
  processes without a readable directory.
- Never log arguments.
- Unit tests with a fake process table: a Tirion of this repository without a directory is stopped; one of another
  repository, one without a directory or a matching argument, and one in our own process group are left alone. One test
  on Linux with a real, harmless child process checks that `procTable` returns its arguments.

Docs: `docs/DECISIONS.md`, two sentences.

Done when a restart after `kill -9` stops a Tirion whose working directory is hidden.

## T109 · The cleanup after a crash stops only its own processes
Kind: agent
Needs: T108
Verify: `timeout 1200 pnpm check`

`leftoverTest` in `src/heartbeat/leftovers.ts` counts every process whose directory is in a `nightaudit-*` temp folder as a
leftover, whoever made the folder, and `stopProcesses` then signals its whole process group. Seen on Dec 22: a drill was
ended with SIGTERM 3 s after it started because another drill started beside it, and an unrelated `sleep` in
`/tmp/nightaudit-victim-*` was killed. Two repositories that are audited in the same night can stop each other this way:
mutmut and `claude` work in such folders, and a child started with `execFile` shares the process group of its run.

- The temp folders that a run works in carry the pid of the process that made them: `nightaudit-<pid>-XXXXXX` in
  `withTempDir` (`src/adapters/shared.ts`) and `nightaudit-worktree-<pid>-XXXXXX` in `withDetachedWorktree`
  (`src/git/worktree.ts`). One shared helper makes the name and one reads the pid from it.
- A process in a temp folder is a leftover only when the folder's name has a pid and no process with that pid is in the
  process table that was just listed. A folder without a pid, such as those of the drill, the demo and the doctor, is never a
  reason to stop a process. A reused pid only means that something is left running, which is the safe side.
- `removeTempDirs` never removes a folder whose pid is alive, whatever its age. The other rules stay: this user, older
  than an hour.
- Processes in this repository's `.nightaudit/worktrees/` and a Tirion with a prompt file of this repository are found as now.
- Unit tests with a fake process table: a process in the folder of a dead pid is stopped; one in the folder of a live pid,
  one in a folder without a pid, and one in another repository's worktree are left alone; an old folder of a live pid is
  kept. One test on Linux with a real, harmless child in a `nightaudit-*` folder without a pid: it survives
  `cleanLeftovers`. Do not weaken `NIGHTAUDIT_KEEP_LEFTOVERS`.

Docs: `docs/DECISIONS.md`, two sentences.

Done when two drills can run side by side and both end with `Drill: PASS`.

## T110 · An old test that fails is not a suspected bug
Kind: agent
Needs: T108
Verify: `timeout 1200 pnpm check`

pathe#14 was a false alarm. Tirion had only added `test/_glob.test.ts`, whose tests passed. Two existing tests in
`test/glob.spec.ts`, a file it did not touch, passed both baseline runs (`flaky: []`, `failing: []`) and then ran into
vitest's 5 s limit. `classifyNewTestFailure` in `src/pipeline/guardrails.ts` calls every failure `suspected-bug` when only
tests changed, and `checkNewTests` in `src/pipeline/fix-checks.ts` runs the suite once.

- When tests fail in `checkNewTests` or `checkIssueFix` that are neither flaky nor failing in the baseline, run the suite
  once more, inside the commit's budget (`meter.time`), and compare the two runs. Without such a failure there is no second run.
- `checkNewTests`: a failure is a `suspected-bug` only when the test failed in both runs and its file is one that the
  diff added or changed. A test in a changed file that failed once is unstable: the attempt is `stopped` with a reason that
  names it, and no pull request claims a bug.
- A failing test in a file that the diff did not touch says nothing about the new tests, as no source changed. It is
  handled like a flaky test of the baseline for the rest of this check, also when the kills are counted, and one log line
  names it. CI still has to pass before anything merges.
- `checkIssueFix`: the source did change, so an existing test that fails in both runs still refuses the fix, as now. One that
  passes in the second run does not.
- `lost` tests are judged as now. The property tests (`src/pipeline/fuzz.ts`) keep their own rule.
- Unit tests with fakes for each case, among them the one of pathe#14: a new passing test file and an old, untouched test
  that fails in both runs gives a `ready` fix, not a suspected bug. A new test that fails twice is still a suspected bug,
  and the demo and the hostile drill still end as before.

Docs: `docs/GUIDE.md` where it explains suspected bugs, and `docs/DECISIONS.md`, at most three sentences.

Done when pathe#14 would not have been opened, and a new test that really fails still is.

## T111 · SonarQube is asked again about a fixed issue
Kind: agent
Needs: T108
Verify: `timeout 1200 pnpm check`

The report of pathe's scene says `6 found, 0 fixed and confirmed closed by SonarQube`, although SonarQube closed both issues of
pathe#13. `confirmFixes` in `src/pipeline/confirm.ts` asked 44 s before the analysis of the merge was done, recorded
`open`, and does not ask again that night because the effect key `<night>:<issue>:confirmed` is done. `src/cli/run.ts` calls it
again right before the report, but that call finds nothing to ask.

- An answer other than `closed` does not settle an issue: a later call in the same night asks again. `closed` is final.
  Each recorded answer keeps an effect key of its own (such as `...:confirmed`, then `...:confirmed-2`), the readers of
  these keys use the newest answer of a night, and ledgers with the old key still work. An answer equal to the last one
  of the night is not recorded again, so a long night does not fill the ledger.
- The call before the report in `src/cli/run.ts` first waits for SonarQube's analysis of the newest merge commit of the
  night that merged a SonarQube fix, with `sonar.waitForAnalysis({ branch: mainBranch }, mergeCommit, 10 minutes)`, and only when
  an issue of the night is not confirmed yet. A timeout or an error is one log line; then it asks anyway. The calls in the
  Reporter step do not wait.
- What goes to **Needs you** stays: only an issue that is still open the night after its fix was merged.
- Unit tests with a fake SonarQube and clock: `open` then `closed` in one night is reported as closed; `closed` is not asked
  again; two times `open` is recorded once; a timeout of the wait still asks and never fails the run; an old ledger is read.

Docs: `docs/GUIDE.md` (it says "once per night" in the report section and in Limits) and `docs/DECISIONS.md`, two sentences.

Done when the report of a night like pathe's says that 2 issues are fixed and confirmed closed.

## T112 · The guide says what has been shown
Kind: agent
Needs: T108
Verify: `timeout 1200 pnpm check`

Documentation only; no source changes. `docs/GUIDE.md` and `docs/ACCEPTANCE.md` disagree, and a judge reads both.

- `docs/GUIDE.md`, Limits, says that no run on a real repository has fixed a SonarQube issue. One has: pathe#13 on Dec 22
  (`docs/ACCEPTANCE.md`, "SonarQube scene on pathe"). Say so with the link, and that it was a two-hour run and not the
  official one. Keep that no run on a real repository has found a real suspected bug.
- The guide says that the **Agents** table has one row each for `analyst`, `triage` and `reviewer`. It has four; add
  `repair-brief`. Correct other places in the guide that name only three agents.
- Replay section: the pathe window is 45 commits replayed with `--from c885fe6`, since `--from` names the last commit that is
  already there. Say that the scene of Dec 22 used only the last 5 (`docs/FORKS.md`).
- Python: say in Limits that the Python adapter has been run on the sample project with real tools, and not yet on a
  real repository.
- Check every other statement in the guide's Limits against the code and `docs/ACCEPTANCE.md`, and correct what is no longer
  true. Do not change recorded results.

Done when no statement in the guide contradicts `docs/ACCEPTANCE.md` or the code.

## T113 · Reports can go to a branch of their own
Kind: agent
Needs: T108
Verify: `timeout 1200 pnpm check`

The report and the run log are pushed straight to `main`. On a protected `main` that fails, so many teams cannot publish them.

- New key `report.branch`, a branch name, by default `mainBranch`. Validate it like `mainBranch`; a name under `nightaudit/` is
  refused with a reason, since those branches belong to the fixes and may be replaced.
- `src/report/files.ts` and `src/report/publish.ts`: `reportCommitter` works on that branch. When it is not on the remote yet
  (`remoteHead` in `src/git/remote.ts`), the first report creates it from the head of `mainBranch`. It is never forced.
  After a kill or a lost connection, the same report is still committed only once.
- Links to the report and the run log (`linkTo`) point to that branch. The picture in Slack uses the commit's SHA and stays
  as it is. `src/pipeline/intake.ts` needs no change: with another branch, `main` has no report commits.
- The error of a push that a protected branch refuses names `report.branch` as the way out.
- Unit tests with a local bare repository: the default behaves as before; a missing branch is created and gets the report
  and then the run log; `main` stays unchanged; a repeated call makes no second commit; the refused names.
- Add the key to `configTemplate` in `src/init/templates.ts`, the guide's configuration table, the README's sentence about pushing to
  `main`, and the guide's limit on a protected `main`. `docs/DECISIONS.md`: two sentences, why a branch and not a
  pull request per night (nobody has to merge anything, and `main` gets no noise).

Done when a repository with a protected `main` gets its report, its run log and working links.

## T114 · Files can be left out of the audit
Kind: agent
Needs: T108
Verify: `timeout 1200 pnpm check`

`scope.include` can only add files. Generated code, vendored code and migrations inside `src/` cannot be left out.

- New key `scope.exclude`, a list of globs, empty by default. A file that matches it is out of scope, also when `scope.include`
  matches it. The same matching as `include` (`posix.matchesGlob` in `src/config/scope.ts`).
- `isInScope` and `scopedFiles` take the scope (`include` and `exclude`) instead of the list, and every caller passes both:
  `src/pipeline/intake.ts`, `src/replay/plan.ts`, `src/replay/replay.ts`, `src/cli/replay.ts` and `src/doctor/supply.ts`. No place may look
  at `include` alone.
- Unit tests: exclude wins over include; an empty list changes nothing; a commit that changes only excluded files has no code
  in scope, in the audit and in `replay --plan`.
- Add the key to `configTemplate`, the guide's configuration table, and `docs/DECISIONS.md` in one sentence.

Done when an excluded file is never mutated, never handed to Tirion as a file to fix and never counted as in scope.

## T115 · Teams choose which SonarQube issues are fixed
Kind: agent
Needs: T108
Verify: `timeout 1200 pnpm check`

Every SonarQube issue on the changed lines goes to Tirion. A team may not want fixes for minor issues or for one rule.

- New keys: `sonar.minSeverity`, one of `INFO`, `MINOR`, `MAJOR`, `CRITICAL`, `BLOCKER`, by default `INFO` (everything); and
  `sonar.ignoreRules`, a list of rule keys such as `typescript:S1135`, compared exactly, empty by default.
- The filter is one pure function used in `analystStage` (`src/pipeline/analyst.ts`), after `sonar.newIssues`. Issues that it leaves
  out are not given to the agent or to Tirion and are not counted as found. An issue with a severity that is not in the
  list is kept: never drop what is not understood.
- Nothing is hidden: the stage's result has the number of issues left out, optional so that old ledgers still work, and the
  report's "Limits of this report" says for example `3 SonarQube issues left out by sonar.minSeverity or sonar.ignoreRules`.
- The quality gate, the hotspots and the issues that a failed gate names in a repair are not filtered. The gate still
  decides what merges; say so in the guide.
- Unit tests: each severity limit, an ignored rule, an unknown severity, the count in the report, an old ledger without the count.
- Add both keys to `configTemplate`, the guide's configuration table, and `docs/DECISIONS.md` in two sentences.

Done when a team can leave out minor issues or a rule, and the report says how many were left out.

## T116 · Pull requests reach the right people
Kind: agent
Needs: T108
Verify: `timeout 1200 pnpm check`

Pull requests of Night Audit have no labels, and nobody is asked to look at those that wait for a person.

- New section `pullRequests` with `labels` and `reviewers`, both lists, empty by default. A reviewer is a login or
  `organization/team`; validate the form of both, since they become arguments of `gh`.
- Labels are added to every pull request after it was opened: `gh pr edit <number> --add-label <name>`. Reviewers are requested
  with `--add-reviewer <login>` only when the pull request is left for a person: the Gatekeeper's decision is anything other than
  a merge, a suspected bug included. A merged pull request asks nobody.
- Not in `gh pr create`: there a label that does not exist, or a reviewer who is the author, would stop the pull request itself.
  A failure here is one redacted log line that names the setting. It never parks a commit or changes a merge.
- Both go through the ledger with effect keys of their own in `PullRequests` (`src/git/github.ts`), such as `<step>:labels`, so that a
  restart does not repeat them. Adding the same label or reviewer twice does no harm, so an interrupted try may run again.
- Unit tests with a fake `gh`: the arguments; reviewers only on a pull request that waits; empty lists call nothing; a
  failure changes no decision; a restart does not repeat a finished one.
- Add the keys to `configTemplate`, the guide's configuration table (with the notes that labels must exist and that GitHub does not
  let the author review), and `docs/DECISIONS.md` in two sentences.

Done when a waiting pull request has its labels and asks the configured reviewers, and a wrong name breaks nothing.

## T117 · The night's model and the wait for CI are settings
Kind: agent
Needs: T108
Verify: `timeout 1200 pnpm check`

Tirion's model at night is whatever is saved on the machine, and CI that needs more than 30 minutes always parks a commit.

- New key `tirion.model`, a model name, by default not set: then Tirion's own saved setting counts, as now. When set, `buildArgs` in
  `src/tirion/run.ts` adds `--build-base-model <name>` (checked in `tirion --help`; `autobuild.sh` uses it too), also when a
  session is resumed. Validate it like `agents.claudeModel`, so that it cannot look like an option, and allow a `/`.
- New key `budgets.ciWaitMinutes`, a whole number of 1 or more, by default 30. It replaces the constant `CI_TIMEOUT_MS` in
  `src/pipeline/analyst.ts` and `src/pipeline/gatekeeper.ts`, for CI and for SonarQube's analysis. The reasons that name the minutes show
  the configured number.
- The report's small print names the model of Tirion when it is set (`src/report/provenance.ts`).
- Unit tests: the arguments with and without a model, also on a resume; a name such as `--yolo` is refused; the wait ends
  after the configured minutes, in both stages, and the reason names them.
- Add the keys to `configTemplate` (`tirion.model` as a comment, since it has no default), the guide's configuration table, the places in
  the guide that say 30 minutes, and `docs/DECISIONS.md` in one sentence. `test/docs/readme.test.ts` finds keys by their defaults, so
  check there that `tirion.model` is documented too.

Done when a slow CI and a choice of model need a line in `nightaudit.yml` and no change of the code.

## T118 · Slack only when something needs you
Kind: agent
Needs: T108
Verify: `timeout 1200 pnpm check`

A message every morning that says "nothing needs you" is soon muted, and then the one that matters is missed.

- New key `report.slackWhen`, `always` (the default, as now) or `needs-you`. With `needs-you`, a night is posted only when
  `needsCount(needsYou(report))` is above 0 (`src/report/needs.ts`), or when the report could not be committed, since then nobody would find it.
- In `publishNight` (`src/report/publish.ts`). A message that is not sent is one log line, `Slack: nothing needs you, no message
  (report.slackWhen)`, and records no effect, so that a report of the same night that needs somebody later is still posted once.
- The report and the run log are published as always.
- Unit tests: both values on a night that needs nobody and one that does; a report that could not be committed; a second publish
  in the same night after a commit was parked.
- Add the key to `configTemplate`, the guide's configuration table and its Slack section, and `docs/DECISIONS.md` in one sentence.

Done when a team can choose to hear from Night Audit only on nights that need a person.

## T119 · A morning report worth reading over coffee
Kind: agent
Needs: T108
Verify: `timeout 1200 pnpm check`

The hackathon judges the morning report as "clear, useful, honest about what went wrong and fun to read", and advises to keep
it short. Ours starts well and then reads like an audit log: `tests for 03affa9` does not say what is protected now, 15
briefs say that there was nothing to fix, 54 commits are listed one by one, and a failing test shows the runner's internals.
All of this comes from the ledger as it is: a report rebuilt from the ledger of Dec 21 must profit too, so a field that an
older ledger lacks is left out, never guessed. No model writes any of it.

- **Merged** (`pullItem` in `src/report/content.ts`) says what each merge protects, first the subject of the audited commit, then the
  effect, then the link, such as: `fix(withoutBase): collapse leading slashes (#335)`: 1 change at `src/utils.ts:333` that
  no test noticed is now caught. [#6](...). For a SonarQube fix: the number of issues, their rule and places. At most three
  places, then `+N more`. `ReportedPull` gets what it needs from the fix in the ledger (`killed`, `issues`). The reason of the
  merge and the reviewer's verdict stay in **Evidence**; an objection of the reviewer or a repair is still shown here too.
- **Scope:** `Commits audited` says how many had code to check, such as `54 (31 human, 23 bot), 15 with code in scope`: those whose
  intake has a file with changed lines. The headline stays short, but calls merged test pull requests `test pull requests`, not
  `fixes`; `fixes` is only for SonarQube fixes.
- **What went wrong**, a new section after **Merged**, short plain lines, only what happened: the run was killed and continued, with
  both times (from the heartbeats, as `src/heartbeat/run-log.ts` finds them, through `ReportContext`); mutants that Tirion could not
  kill; for how many commits SonarQube's coverage could not be read (the failed calls in the briefs' `sonarCalls`); agents that fell
  back to the fixed rules; waits for a plan limit only if the ledger has them. When nothing of this happened the section is left out.
  What needs a person stays in **Needs you** and is not repeated here.
- **Less noise:** **Analyst brief** lists only commits with a SonarQube issue or a surviving mutant, and says how many others had
  nothing to advise on. **Commits** is folded: in Markdown and HTML a `<details>` block with the number in its `<summary>`. The
  **Agents** table leaves out agents that did not run. Everything stays in the report or the run log; nothing is hidden silently.
- **Suspected bugs:** the output drops stack lines inside `node_modules` and Node's internals and shows paths relative to the
  repository instead of the worktree. When only an artefact such as `STACK_TRACE_ERROR` is left as the message, say `the test runner gave
  no message` instead. Pull request texts (`src/pipeline/pull-text.ts`) use the same function.
- **The card** (`src/report/card.ts`): under the big number, `of 76 mutants on the changed lines caught by the tests`, with the real
  number. Update the alt text. `test PRs merged` counts only pull requests of tests; SonarQube fixes are not test PRs.
- Slack uses the same facts and headline; keep it as short as it is.
- Text from commits, tools and models stays escaped, redacted and shown as code. Nothing may break out of `<details>`.
- Unit tests for each point, in Markdown and HTML, with an older ledger without the new fields, a night with a kill, a quiet night and
  a night without anything wrong. Update the snapshots.

Docs: the README's example sentence and its morning section, the guide's section on the report, and `docs/DECISIONS.md` in at most
three sentences. Do not touch the files in `reports/`: the operator rebuilds the official report from its ledger.

Done when a stranger can tell from the first screen what is protected now, what went wrong and what they must do.

## T20 · Video and submission
Kind: manual

What is left for the owner. Deadline: Wed Dec 23, 2026, 11:59 PM IST. Everything here can be done without T109–T119, so a
ticket that is parked does not hold up the submission.

Done, with the record in `docs/ACCEPTANCE.md` unless named otherwise:

- [x] Official run: night of Dec 21 on ufo, 8 h 0 min, no restart, no gap, nobody at the machine, 5 pull requests merged. This is the
      qualifying run; no other run is needed.
- [x] SonarQube scene on pathe, Dec 22: a `kill -9` during the fix, a restart, 2 issues fixed in pathe#13 and closed by SonarQube.
- [x] `nightaudit demo` through `npx`, with an empty cache and again. Slack message with the card.
- [x] The pathe fork is set up (`docs/FORKS.md`). Humanize is left out: nothing in its history raises a SonarQube issue.

Not done and not needed. Do not claim these in the video or the form: a self-audit of this repository since `554bb25`, a run on a
real Python repository, the live tests for Mocha and node:test, the workflow `Action demo`, a trace in Future AGI (waitlist).

After the build has stopped:

- [ ] `./autobuild.sh --list`: note what is parked. CI is green and the quality gate has passed on `main`.
- [ ] Update the run clone (`~/code/night-audit-run`) to `main` and install. Run `scripts/pull-the-plug.sh` and
      `nightaudit drill --hostile` once, one after the other; both end with `Drill: PASS`.
- [ ] If T119 is merged, rebuild the official report in `~/code/forks/ufo` with `nightaudit report --date 2026-12-20`; it reads the
      ledger of the night and marks the report `(rebuilt)`. Compare the numbers with `reports/2026-12-20.md`: they must be the same. Copy the
      `.md`, `.html` and `.png` into `reports/`. The run log is never rebuilt or edited.
- [ ] Copy `reports/runlog-2026-12-20.md` unchanged to `runs/`, where the organisers ask for the log, and point the run log links of
      the README and `docs/SUBMISSION.md` there.
- [ ] `GH_HOST=github.com pnpm evidence`, since `docs/EVIDENCE.md` stops at 95 pull requests. Commit and push all of this, then check CI
      and the gate again.

Video, 3 minutes or less, following `docs/DEMO.md`:

- [ ] It shows Tirion building with SonarQube checks, the agents at work, the pull-the-plug test and the morning report. Say that
      the commits are replayed, that the drill uses fakes for GitHub, SonarQube and Tirion, and that the 8 hours were
      unattended but mostly waiting (17 minutes of work).
- [ ] Do not reset the ufo or pathe fork before the video is final.
- [ ] Public or unlisted, checked in a private window. No secret on screen.

Submission, https://www.wemakedevs.org/hackathons/nightshift/submit :

- [ ] Bring the draft `.autobuild/submission-draft.md` up to date first. It says that no SonarQube fix was merged on a real repository, but
      pathe#13 was; its number of tickets is old; and its answer on `recovery_exhausted` is from before T107.
- [ ] Repository, SonarQube project, run log in `runs/`, video, morning report, and the feedback on Tirion and Omega.
- [ ] The README's section "AI tools used" lists everything that was used.
- [ ] Optional: posts on X and LinkedIn that tag Sonar, Future AGI and WeMakeDevs and name the Night Shift hackathon, before the deadline.
- [ ] Submit, open the entry once more and check every link. Then tick the boxes in `docs/SUBMISSION.md`.
