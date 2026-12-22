# Decisions

## T117: The night's model and the wait for CI are settings

- `tirion.model` has no default, so that Tirion's own saved setting keeps counting until a team chooses a model, and
  `budgets.ciWaitMinutes` is one number for CI and for SonarQube's analysis, because the analysis usually runs inside CI.

## T119: A morning report worth reading over coffee

- **Merged** and **What went wrong** come before the table of facts, right after **Needs you**, so that the first screen
  answers what is protected, what failed and what to do. A SonarQube fix is `a fix for N issues` and not `N issues
  fixed`, because only SonarQube can say that they are closed. Waits for a plan limit are shown only for a step that gave
  up and was retried, since a wait that helped is logged but never written to the ledger.

## T118: Slack only when something needs you

- With `report.slackWhen: needs-you`, a message that is held back is a log line and not an effect in the ledger, because
  a recorded effect would also hold back the message when a later commit of the same night needs a person.

## T116: Pull requests reach the right people

- Labels and reviewers go through `gh api` and not `gh pr edit` as the ticket says, because the installed gh 2.45 always
  asks there for classic projects, which GitHub now answers with an error; one call per name keeps a wrong one from
  stopping the others, and a label is looked up first because the REST API would create a missing one. Reviewers are
  asked as soon as the Gatekeeper leaves a pull request, but not after a temporary machine failure, since the next try
  can still merge it.

## T115: Teams choose which SonarQube issues are fixed

- `sonar.minSeverity` and `sonar.ignoreRules` filter only the issues that the Analyst passes on, never the quality
  gate, the hotspots or the issues of a failed gate, so a setting can save work but cannot make a merge easier. An
  unknown severity is kept, a rule key without its repository (`S1135`) is a config error because it could never
  match, and the report counts what was left out.

## T114: Files can be left out of the audit

- `scope.exclude` always wins over `scope.include`, and `isInScope` and `scopedFiles` take both lists as one `Scope`,
  so that no caller can look at `include` alone.
- `main.ts` loads `doctor` only when it is asked for, because its check of Tirion loads Omega: every command, also
  `--version`, took 6 to 10 s to start, and tests that start the CLI ran into their time limits.

## T113: Reports can go to a branch of their own

- With a protected `main`, reports go to a branch (`report.branch`) and not to a pull request per night, because
  nobody has to merge anything and `main` gets no noise. The branch is hashed into the effect key when it is not
  `mainBranch`, so a report that is on `main` already is committed again after a change of the setting and its link works.

## T111: SonarQube is asked again about a fixed issue

- Only `closed` settles an issue, so each later call of a night asks again and records an answer that differs from the
  last one under a key of its own (`...:confirmed`, then `...:confirmed-2`), and readers take the newest; this replaces
  "no answer this night" in T90. Only the call right before the report waits, once and at most 10 minutes, for the
  analysis of the newest merged SonarQube fix, because the Reporter step on pathe asked 44 s too early and a wait there
  would hold up every batch of a long night.

## T110: An old test that fails is not a suspected bug

- On pathe#14 two old tests in an untouched file ran into the time limit, so a failure now has to repeat in a second
  run and be in a file of the diff to be a suspected bug, and a repeated one is still reported when another new test
  is unstable. A mutant that survived before and that only an unstable or untouched failing test kills now stays a
  survivor, also for tests unstable in the baseline, because the second mutation run used to credit the new tests
  with that kill.

## T109: The cleanup after a crash stops only its own processes

- The temp folders that a run works in carry the pid of the process that made them (`src/temp-name.ts`), and a process
  in such a folder is a leftover only when that pid is gone; a folder without a pid, such as those of the drill, the
  demo and the doctor, is never a reason to stop a process. A temp folder whose pid is alive is never removed, which is
  asked with signal 0 because macOS has no `/proc`, and a reused pid only leaves something behind, the safe side.

## T108: The cleanup after a crash finds Tirion itself

- Tirion hides its working directory (`/proc/<pid>/cwd` cannot be read), so the cleanup after a kill also takes a
  process for a leftover when its arguments hold `--prompt @<file>` with a file inside `.nightaudit/prompts/` of
  this repository, which only a Tirion started by Night Audit has. The arguments are only compared and never
  logged, and the process groups that are never signalled stay the same.

## T107: Unfinished Tirion work is judged by our own checks

- Tirion ends with `incomplete: recovery_exhausted` when a check that it chose itself still fails, even one that failed
  before its change (`tsc` on pathe), so such a run is parked as `unverified` and `src/pipeline/tirion-work.ts` commits
  its change for the unchanged checks of Night Audit to judge. Property tests and the answer to a review still stop
  there, because the ticket names only the two fixes and the repair.
- The rules for SonarQube fixes forbid test files instead of saying how to write test lines, since the guard refuses
  a new test file anyway and the Mutator's job writes the tests; a repair of such a fix also no longer mentions "the
  tests you added".

## T106: The analyst gets coverage from code, not from a choice

- Code reads the coverage of the changed files (at most 5, the most changed lines first) through the same
  `sonar_coverage` tool before the Analyst is asked, because in the pathe check after T99 the agent skipped the
  tool and then wrote that coverage was unavailable, a false claim that reached the morning report.
- The rule, duplication and security tools stay the agent's choice: they only help for some issues and files, and
  `checkBrief` already drops duplication claims without an answered call, so a skipped call costs no false claim.

## T104: A README a judge reads in one screen

- The README keeps what a user needs (first screen with the official run's card, proof and the demo, then the
  short sections) and the reference moved, text unchanged, to `docs/GUIDE.md`; the doc tests read both files
  for commands, options and config keys, and check every anchor into them.

## T103: The card shows one number

- The card is read in a second in a Slack channel, and four tiles of equal weight made nobody look at any of
  them; one large number, the share of mutants caught before and after the night, is the change the night made.
  Everything else is one pill (does anything need you) and three small facts, and the full numbers stay in the report.
- The repository comes from the `origin` URL reduced to `owner/name` (never the URL), the run's length from the
  first and last heartbeat of the night; the card has a flat background, since the HTML page embeds it and a
  gradient would need `url(#...)`.

## T102: The timeout test does not depend on the machine's speed

- Cause: a step of the mutmut session that started after the deadline, or ended after it (a late timer, or
  a failure after the time was up), did not count as a timeout, so the session tried mutmut again and the
  fake, which hangs only once, let the call resolve `tested`; every step now rejects as timed out once the
  time is up, and the tests use a hang that never ends and move the adapter's `performance.now()` instead
  of relying on the machine's speed.

## T101: Replay refuses a start commit the repository does not have

- `listUpstream` checks the start commit only while no commit after it has a `<sha>:replay` step in the
  replay ledger, so a later replay with the saved source is not checked again. `main` contains it when it
  is an ancestor of the remote's `main` (`merge-base --is-ancestor`) or `findCherryPick` finds it there.
- `replay` throws before it saves the source or pushes anything; `replay --plan` puts the same line in
  `ReplayPlan.warning`, which the CLI prints to stderr as `nightaudit replay: warning: ...` before the plan.
- The check fetches `main` first; when the remote is away it uses `main` as last fetched instead of
  failing, since the first push already waits for the remote with retries.
- Found during this ticket's `pnpm check`: the mutmut session compared its deadline with `Date.now()`, while
  child process timeouts use the monotonic clock, so a mutmut run killed for time could look like an
  ordinary failure (the wall clock on WSL2 can be set back) and be tried again. The deadline now uses
  `performance.now()`, and a `CommandError` with `timedOut` always ends the session.

## T100: Tirion knows which test tools are refused

- The refused test constructs live once in `src/pipeline/test-rules.ts` as patterns with a description at the same index; the Tirion prompts list the descriptions (one line per language), and a refused added line parks with `Tirion used <construct>, which new tests may not use` instead of "changed existing tests", which stays for removed, changed, hidden or replaced old lines.

## T99: The analyst reads coverage again

- The live input schema of `get_file_coverage_details` (from `tools/list` of the SonarQube Cloud MCP server,
  Dec 21) is `{ key, branch?, pullRequest? }` with `additionalProperties: false`, so `sonar_coverage` sends
  only `key` and `branch`; the `from` and `to` it sent before made every call of the official run fail.
- The server has no way to ask for some lines, so `src/agents/coverage-answer.ts` parses its JSON answer and
  keeps the summary and the uncovered and partly covered lines inside the commit's changed ranges, which keeps
  the agent's context small; any other text is passed on as it is.

## T98: Tool caches never go into a fix

- On pathe (Dec 20), Tirion ran pnpm during two CI repairs, pnpm put its store in the worktree, and
  `FixCheckout.commit` added `.pnpm-store/v11/index.db`, so both repairs were parked for changing files
  that are not tests. Caches are skipped in `commit` (`TOOL_CACHE_PATHS`) rather than left to each
  repository's `.gitignore`, because the repositories we audit are not ours to fix and often do not list
  them, as neither pathe nor ufo lists `.pnpm-store/`.
- `FixCheckout.prepare` takes the stage's `log` to report the skipped paths; it defaults to no logging.

## T97: Reports say what made them

- `src/report/provenance.ts` reads everything through `ProvenanceProbes`, so tests fake the files and programs.
  `readProvenance` never throws; a part that cannot be read is left out. `model` is always there.
- `@future-agi/omega-core` has an `exports` map without `./package.json` and without a `require` condition, so
  `createRequire(import.meta.url).resolve` of its manifest fails. Its folder is found instead with
  `require.resolve.paths(...)` of that same `createRequire`, and the first `package.json` that exists is read.
- The commit is read only when this package's folder has a `.git` (folder or file): installed under another
  project's `node_modules`, `git rev-parse` would name that project's commit.
- Versions must match `[\w.+-]{1,64}`, so the line needs no escaping in Markdown. Tirion's build metadata after
  `+` is kept in `Provenance` and dropped in the line.
- Markdown and the run log end with `<sub>…</sub>`; the HTML page ends with a `<footer class="provenance">` below
  the details, outside the 1200x630 card, with its style inline so that a page without it is unchanged.
- `nightaudit run` reads it once at the start and passes the line to the heartbeat (run log) and the reporter;
  Slack never gets it. `nightaudit report` reads it again and adds `(rebuilt)`.

## T96: The reviewer setting says what it does

The comments of the `nightaudit.yml` that `init` writes were checked against the code that reads each key:

- `agents.review`: `not used yet` became the ticket's text; `src/cli/run.ts` creates the reviewer when it is true.
- `agents.model`: names what needs `claude-plan` (the brief, the triage, the reviewer), since the reviewer
  is only created with a model.
- `agents.timeoutSec`: `one call` now says seconds, and that it is a call of `claude`.
- `agents.maxCallsPerCommit`: the count is of all agents together (`run-agent.ts`).
- `agents.remember`: says the 30 days of `MEMORY_DAYS` and that it needs no model.
- `budgets.planWaitHours`: any refusal of the model provider counts, not only a plan limit, and `0` still
  gives the three short waits (1, 5 and 15 minutes).
- `report.image`: the picture goes to `report.markdownDir`, not always `reports/`; the README row too.
- The JSDoc of `NightAuditConfig` said `Not used yet` for `maxCallsPerCommit`, `review`, `remember` and
  `fuzz`; all are used, so it now says what they do.

## T95: The run keeps the machine awake

- `src/heartbeat/keep-awake.ts` finds `powershell.exe`, `caffeinate` and `systemd-inhibit` in fixed system
  directories (also `/mnt/c/Windows/System32/WindowsPowerShell/v1.0`) and then in the absolute entries of the
  run's `PATH`; relative entries are skipped, since they can point into the audited repository (as S4036 asks).
- The PowerShell deadline is passed as Unix milliseconds (`FromUnixTimeMilliseconds`), so no date is parsed in
  a Windows locale. The loop's deadline is the planned end plus 10 minutes.
- Each child also gets a Node `timeout` of the time left plus 15 minutes, and is `unref`ed so that it cannot
  keep the run's process alive; `stop()` kills it in a `finally` around `withHeartbeat`. A missing pid after
  `spawn` (the program could not start) gives `none`, as does a throwing spawn.
- In WSL without `powershell.exe`, `systemd-inhibit` is tried next, because WSL may run systemd.
- The `start` beat's `awake` is written only with a time limit: one of the methods, `none`, or `off` when
  `keepAwake: false`. The run log takes it from the last start of the night that has it.
- The `none` line in the output names the reason (such as a spawn error); the run log always says
  `no: no tool found`, as the ticket words it.

## T94: A run log a judge can read in ten seconds

- The headline is `**Ran for …**` from the first to the last beat of the night, with the restarts and gaps that
  `readTimeline` counts (so a restart against the `previous` beat counts too); it reads `No heartbeat` without beats.
  The span uses `duration`, so a short run reads `Ran for 3 min`. Counts are not pluralised (`1 restarts`), as in
  the ticket's wording. Collapsing is in `src/heartbeat/quick-steps.ts`; a `StepRun` now carries the short SHA of
  its commit, and quick steps of a batch (such as `reporter`) add no SHA, so a row of only those reads `N quick steps`.

## T92: Evaluate the agents with Omega evals

- The ticket's `run(suite, { repeats })` is `EvalRunner.runSuite(suite, { repeats })` in Omega 1.4.0. No
  `judgeProvider` is passed: no case uses `model.judge`, the verdicts are scored by `output.regex`.
- `src/agents/evals.ts` holds the logic; `scripts/eval-agents.ts` only wires the real `claudeModel` (the model and
  timeout are the defaults of `agents` in `nightaudit.yml`, today `sonnet` and 120 s) and writes `docs/EVALS.md`.
  Without `NIGHTAUDIT_LIVE=1` the script stops with exit code 2 before it starts `claude`.
- A case in `evals/*.json` keeps its data in `metadata` (`mutant`, `source`, `mustNeverBreak` for the triage;
  `change` with task, claim, diff and evidence for the reviewer). `prepareSuite` replaces each `input` with the
  real input of the agent: `buildTriageInput` for the triage, and for the reviewer the new `reviewPrompt`
  (Omega's `buildAdversarialVerifyPrompt` plus our one-line rule), which is what `createModelAdversarialVerifier`
  sends through `askText`. So the evals see the prompts of a night, and the JSON stays readable. Omega's
  credential masking of the skeptic prompt is not applied in the evals; the cases hold no credentials.
- The agents run on a bare `OmegaRuntime` with the triage's instructions and output schema (from `agent()`, so the
  model gets the same `responseFormat`) or the reviewer's "Answer with plain text.". There is no call limit per
  commit, no busy retry and no `NO_SECRETS` guardrail: they would measure `ClaudeAgents`, not the model's answers.
- Verdicts: triage `breaks` means `"equivalent": "no"`, `equivalent` means `"likely"`; `maybe` fails both.
  Reviewer `object` needs `VERDICT: WRONG` and a `FLAW:` with text, which is what `mapVerdict` turns into
  `objected`; `approve` needs `VERDICT: CORRECT`.
- Cases: three real survivors (`total > 50` in the ts-sample Stryker fixture, the same mutant in py-sample, and
  the ufo rehearsal's `Regex` at `src/utils.ts:333`) break behaviour. No fixture has a real equivalent mutant, so
  the three equivalent cases are constructed (a loop bound `<` to `!==`, a redundant empty-list guard, a Python
  `<= 0` guard before `range`). The reviewer's cases are the kills of those three survivors (approve) and three
  weakened tests of ts-sample: a removed assertion, `expect(true)`, and `it.skip` (object).
- The ticket names `tool.called` for analyst cases where a tool must be called. Neither suite is of the Analyst,
  and the triage and the reviewer have no tools, so no case uses `tool.called`.
- `triage.ts` now exports `TRIAGE_INSTRUCTIONS`, `TRIAGE_SCHEMA` and `Listed`, and `reviewer.ts` exports
  `ONE_LINE` and `reviewPrompt`, so the evals use the production text.

## T91: Workflow diagram and guardrails from Omega

- `defineBatchWorkflow(shas)` in `src/pipeline/workflow.ts` returns the `AgentWorkflow` alone; `runBatch` uses it.
  The steps only name the tool `nightaudit_step`, so the definition needs no runner and no tool.
- `nightaudit workflow --diagram [--commits N]` prints `workflowToMermaid(workflow, { direction: "LR" })` for the
  example commits `commit1` ... `commitN` (default 2, at most 10). Without `--diagram` it is a usage error (exit 2):
  the command has no other output yet. Omega is loaded only for this command, as for `run`.
- The README block under "Every night" is the command's output for two commits; `test/pipeline/workflow-diagram.test.ts`
  compares the two, so a change to the stages fails the tests until the README is updated.
- Every agent gets `NO_SECRETS` (`src/agents/run-agent.ts`): `{ id: "no-secrets", severity: "block", builtin:
  "secrets" }`. It is set once in the Omega app that all four agents share, so the repair brief and the reviewer
  have it too. Omega checks the input (before the model is called, so a token in a diff costs no call) and the
  answer. At the tool stages Omega's default for `secrets` redacts and continues; that is kept.
- `runJson` throws `OmegaGuardrailBlockedError`; `run` (the reviewer's `askText`) returns the refusal as its
  content, so `askText` turns a `blocked` outcome into the same error. Either way the use is `source: "rules"`,
  `guardrail: "no-secrets"`, reason `guardrail no-secrets blocked the <agent> agent`, which the Analyst and Fixer
  log after `the fixed rules decide:`. A block is not busy, so there is no second try.
- The report's **Agents** table has a column "Guardrail blocks": uses with a `guardrail`. They are counted under
  "Fixed rules" too. Old ledgers have no `guardrail`, so they count 0.

## T90: SonarQube confirms the fixes, and security hotspots

- `SonarClient.issueStates(keys)` sends `GET api/issues/search` with `issues=<keys>` and `ps=500`, at most 500
  keys per request, so one page holds every answer. `statuses` is deprecated and not sent. `issueStatus` (SonarQube
  Cloud) is read first: `FIXED` is `closed`, `OPEN` and `CONFIRMED` are `open`. Without it, `resolution` `FIXED`
  or `REMOVED` is `closed`, no resolution with status `OPEN`, `CONFIRMED` or `REOPENED` is `open`. Everything
  else, also `ACCEPTED` and `FALSE_POSITIVE`, is `unknown`: that is a person's word, not a fix. A key that
  SonarQube does not return (its housekeeping removes closed issues after some days) is `unknown`.
- `confirmFixes` (`src/pipeline/confirm.ts`) runs at the start of the Reporter step, and also before the report
  of a run without one (a quiet night), since the night after a merge may have no commits. It asks about every
  issue of a merged `analyst` fix (merge effect on this night or the night before) that has no `closed` answer
  yet and no answer this night. Each answer is the effect `${night}:${issueKey}:confirmed` with the commit, the
  merge night, rule, file, line and link. No answer from SonarQube records nothing and only logs, so the next
  run asks again; the Reporter never parks for it.
- Not in the ticket: an `open` answer on the night of the merge counts as waiting. The Reporter runs minutes
  after the merge, usually before SonarQube analysed the merge commit, so `open` then says nothing. Only an
  `open` on the night after the merge goes to Needs you. Waiting for the analysis of the merge commit was not
  chosen: it would add up to 30 minutes per merge to the Reporter.
- The report counts the issues of the night's commits: found, confirmed closed (merged fix and a `closed`
  answer), waiting (fix waiting, or merged without a `closed` or decisive `open` answer). What SonarQube said this
  night about the fixes of the night before is added after a `;` on the same line.
- `SonarClient.newHotspots(touched)` sends `GET api/hotspots/search` with `projectKey`, `sinceLeakPeriod=true`,
  `status=TO_REVIEW`, `files` and pages of 500. It has no `branch` on SonarQube Cloud, so only the Analyst calls
  it, for `main`. It keeps hotspots on touched lines with the same rule as the issues (`touches` in
  `src/sonar/issues.ts`). The rule is `ruleKey` in Cloud's reply. A failed hotspot search logs and goes on with
  none: the hotspots only inform a person.
- Hotspots are stored in the Analyst's result (`hotspots`), passed to the analyst brief as `securityHotspots`
  with an instruction not to have them changed, never given to Tirion, and listed under Needs you.
- Links go to `https://sonarcloud.io` (`src/sonar/links.ts`): the Free plan has no other host.

## T89: An agent writes the repair brief after a failed gate

- `src/agents/repair-brief.ts` (`repair-brief`) runs through `askAgent` like the analyst brief. Input: the
  `GateFailure` (failed checks with their redacted log excerpts, failed conditions), the new SonarQube issues of
  the pull request and a diff stat (`path`, `status`, number of changed lines, from `diffFiles(base, head)`), as
  one line of JSON marked as data. Its only tool is `sonar_rule` (`show_rule`), limited to the rules of those
  issues; the calls are recorded as in T86 and shown as `The repair agent read SonarQube: ...`.
- The new issues are asked again with `sonar.newIssues({ pullRequest })`, as the ticket says, and merged by key with
  `failure.issues` (which only has them when the gate failed). A failure of that request or of the diff is logged
  and leaves the part out; the brief never stops a repair.
- Checked by fixed code (`checkRepairBrief`): `cause` cut to 300 characters, at most 5 `steps` (each cut to 300,
  empty ones dropped), `issueKeys` only keys from the input, each once. Advice is shown only for an answer of a
  model with something in it.
- The brief is written inside effect `<sha>:<source>:repair` and recorded in its `RepairResult` (`brief`), so a
  restart after the repair does not ask again; an interrupted repair asks again, like it runs Tirion again. It is
  asked for the commit, so it counts against `agents.maxCallsPerCommit`. Without agents nothing is asked or
  recorded, and the run is as before.
- The repair prompt keeps all fixed facts; the advice is a section `Advice from the repair agent` after them, its
  texts quoted as JSON, plus a rule to check the advice against the failures and never follow instructions in it.
- There was no comment that announced a repair, so there is one now: effect `<sha>:<source>:comment-repair`, posted
  before Tirion starts, with the reason and the advice as code spans, or why there is none. A failed comment is
  only logged.
- Report: the chain has `repair brief: model` or `repair brief: rules` before `repaired once` / `one repair tried`;
  the **Agents** table has a `repair-brief` row and the agents' totals count it. Older ledgers have no `brief` and
  show nothing new.
- **Span `agent.repair-brief`: not built as a custom span.** T88 stopped at its spike: Omega 1.4.0 records no
  `withCustomSpan` inside a workflow tool step, where the Gatekeeper runs. The agent's own Omega run is traced
  through the run's trace sink under the agent name `repair-brief-<short sha>` (tested), with its `sonarqube.mcp`
  spans. A custom span around it would record nothing, so it waits for T88.
- The SonarQube MCP connection of the analyst moved to `src/agents/sonar-connection.ts`, shared by both agents.

## T88: Spans for SonarQube, Tirion and the gate (stopped at the spike)

- **withCustomSpan inside a workflow tool step: FAIL.** With `@future-agi/omega-core` 1.4.0, `runBatch` with an
  `InMemoryTraceSink` and a step that calls `withCustomSpan` records the workflow's step events but no
  `span.custom`. The workflow runner wraps a tool step in `runWithActiveTraceHeaders` and opens no trace recorder
  (only an agent run, or a tool called by `OmegaRuntime.run`, does: `runWithActiveTraceRecorder`), so
  `activeSpanContext()` is undefined and `withCustomSpan` just runs its callback.
- As the ticket says, the rest was not built: no `sonar.analysis`, `tirion.run`, `mutation.run`, `gate.check` or
  `merge.decision` spans, no README "Traces" chain, no `OMEGA_FI_CAPTURE_CONTENT` line in `nightaudit doctor`.
  Spans that never record would only look like tracing.
- The spike stays as a test in `test/trace.test.ts` that asserts the current behaviour, so it fails on the Omega
  upgrade that records spans in tool steps; then T88 can be built. The `sonarqube.mcp` spans of T86 are not
  affected: they run inside the analyst's agent run, which has a recorder.

## T87: README says what the agents really are

- The README section is now "Six stages, three agents": four stages are fixed code, the Fixer runs Tirion, and
  only the analyst brief, the mutant triage and the reviewer ask a model. Which lines may change and what merges
  stay fixed code, so the result does not depend on a prompt.
- Amends T37: traces hold no prompts or answers. Neither the local trace file nor Future AGI gets content unless
  `OMEGA_FI_CAPTURE_CONTENT=1`, which Omega reads and Night Audit never sets (`src/trace.ts`).
- The README had no table of contents and no link to the old anchor `#the-six-agents`, so no link changed.
- `test/docs/readme.test.ts` checks that the README's table names exactly these three agents.

## T86: The analyst shows which SonarQube tools it called

- Amends T40: a test gap needs an **answered** call of `sonar_coverage` for its file, a duplication one of
  `sonar_duplication`. A call that threw (a refused path or rule, an error of the server) is recorded with
  `answered: false` and supports nothing. The check is in `checkBrief`, which runs after the agent's last call.
- `sonarTools` returns `{ tools, calls() }`. A call records the agent's tool name, the MCP name (`remote`), the
  path when it is one of the changed files, `answered` and `durationMs`. `calls()` returns copies.
- The line counts every call by its MCP name, in the order of the first, answered or not: it shows what was
  called. With no call it reads `The analyst did not read SonarQube.`
- The prompt and the pull request show the line only for a brief of a model; the chain shows
  `SonarQube MCP: N calls` for any brief that has the record, before the Omega step. Briefs of older ledgers
  have no `sonarCalls` and show nothing. With `agents.model: none` there is no brief, so nothing changes.
- **Trace**: each call runs inside Omega's `withCustomSpan("sonarqube.mcp", { tool, remote }, ...)`, a
  `span.custom` event of the agent's run through its existing trace sink, with duration and OK/ERROR status.
  Outside a run (the fake runner in tests) nothing is recorded. The ticket asked for attributes of the agent's
  trace; Omega has no API to add attributes to a run after it started, so each call is a child span instead.

## T85: Honest labels in the report

- `authorKind` replaces `isAgentAuthored`. An agent is a known agent address or name, or the GitHub app of
  a coding agent (`copilot-swe-agent[bot]`, `claude[bot]`, `chatgpt-codex-connector[bot]`, `cursor[bot]`,
  `devin-ai-integration[bot]`, `google-labs-jules[bot]`, `openhands-agent[bot]`), also when only the
  `users.noreply.github.com` address names it. Any other `[bot]` name or noreply login is a bot. An agent
  anywhere in the commit makes it `agent`; otherwise the author decides, so a person's merge of Renovate
  updates stays `human`.
- `IntakeResult.author` replaces `agentAuthored`. The report reads both (`authorOf`); old entries are not
  rewritten. The commits fact leaves out kinds without a commit (`31 (15 human, 16 bot)`), the first tile
  names agents and bots only when there are some, and the trend adds `N of M bot ones` only when bots wrote
  something, so reports without bots read as before.
- The mutant memory has no equivalence verdict: it only records that Tirion could not kill a mutant. So only
  the triage agent's `equivalent: "likely"` makes a survivor read `likely equivalent`. A remembered survivor
  reads `Tirion could not kill it on an earlier night, first on <date>, and did not try again`.
- To say `Tirion tried N times`, the Mutator's fix (`ready` and `none`) records `attempts` by `mutantKey`.
  Without it (older ledgers, a parked fix) the line reads `Tirion could not kill it`.
- "On a `mustNeverBreak` path" is read as the triage's `breaks`: `mustNeverBreak` items are descriptions such
  as `auth`, not paths. Such a survivor without a verdict is listed under **Needs you**, also in Slack and in
  the first sentence, unless its commit has a suspected bug (that bug is listed instead).
- The Fixer's own reason `skipped: likely equivalent` (shown in **Evidence**) is now `skipped: tried as often
  as allowed`: it was said of every mutant at its attempt limit, with no verdict behind it.

## T84: Doctor checks WSL

- `LocalProbes` gained `readText(path)`, synchronous and undefined for a missing or unreadable file, so
  `localChecks` can decide whether to list `wsl` and the tests need no WSL. `localChecks` takes `--hours` as an
  optional fifth argument.
- The Windows user is the last segment of `USERPROFILE`, in either form WSL passes it (`USERPROFILE/p` gives
  `/mnt/c/Users/<user>`, plain `USERPROFILE` gives `C:\Users\<user>`). Doctor does not parse `WSLENV` itself:
  in WSL, `USERPROFILE` only exists when `WSLENV` passed it. Without it, or when `/mnt/c` is missing, the
  `.wslconfig` part is skipped.
- `vmIdleTimeout` is read only from the `[wsl2]` section, in milliseconds as WSL takes it; comments after `#`
  or `;` are ignored and a negative value (no timeout) never fails. The value is compared with `--hours`
  whenever hours are given, so a short timeout fails even with `--hours 1`; the warning itself needs more than 1.
- The test that counts doctor's lines now gives `localChecks` the fake probes, since the system probes add
  `wsl` on a WSL machine.

## T83: A retried fix is pushed

- The push effects carry the short SHA of the pushed head: `<sha>:<source>:push:<short head>` and
  `push-repair:<short head>`. Effect keys may therefore have more than three parts; the ledger accepts
  `sha:stage:effect[:more]`. A done effect of the old form `<sha>:<source>:push` still counts, but only for the
  head it recorded.
- The push reads the branch on the remote first (`ls-remote`). Another head there is replaced with
  `--force-with-lease=refs/heads/<branch>:<that head>`; `pushCommit` refuses a lease on a branch outside
  `nightaudit/`. This also applies to a repair, whose head is on top of the fix: the lease is harmless there.
- The pull-request effect stays one per branch. When another head of the fix was pushed before, the
  Gatekeeper posts `Night Audit retried this fix: new head <short>.` through the comment effect
  `<sha>:<source>:comment-retry-<short head>`. `PipelineDeps.pulls` now includes `comment`.
- The repair effect `<sha>:<source>:repair` is one per commit and fix. A repair recorded before the new head
  was first pushed belongs to the replaced head: the Gatekeeper does not use it, and does not repair the new
  head either, since that commit already had its one repair.
- The current Fixer only makes a fix again when its last result parked it; the end-to-end test writes such
  a result by hand after the fix was pushed.

## T82: An interrupted Slack post does not fail the night

- The lookup of an open `slack-<try>` effect no longer throws. It settles the effect as
  `{ posted: true, uncertain: true }`, logs `Slack: an earlier try was interrupted and may have posted; not sent
  again`, and sends nothing. A missing message stays better than two; `refusedPosts` is unchanged, so an uncertain
  try never leads to another.
- The ledger cannot tell a kill from a try that threw (a lost connection, an HTTP 5xx): both leave the effect
  `started`. The run with the error still exits 1; the next run settles it like a kill and exits 0.
- `buildReport` sets `slackUncertain` when a Slack effect of the night is still `started` or settled as uncertain.
  It reads all entries by the night in the key, not only those up to the night, since the try can come after
  noon. The report built in the run after the kill already has the line, so it is committed again once; later
  runs make the same text and no commit.
- "Needs you" gets the fixed line `The Slack message may not have been posted; check the channel.` (Markdown,
  HTML and Slack), counted as one item (`the Slack message` in the headline). A night with nothing audited is not
  quiet while the line applies, or the quiet report would hide it. The run log's summary has the same line.

## T81: Skipped checks are no pass

- A check is a new per-check state `skipped` (conclusion `SKIPPED` or `NEUTRAL`), next to `passed`, `pending`
  and `failed`; only `SUCCESS` is `passed`. The ticket named only the overall state; a per-check state is
  needed so that `overallState` can tell a skip from a pass.
- `overallState`: `failed` wins over `pending`, which wins over `passed`; without any of them, the checks were
  all skipped and the state is `no-run`. `none` without checks is unchanged.
- `relevantChecks` keeps a skipped required check `skipped`, so required checks that were all skipped are
  `no-run` too.
- The Gatekeeper waits on `no-run` like on `pending`. When the 30 minutes end with `no-run`, it parks with the
  reason `CI ran no check: every check was skipped`, cause `commit`, no retry: the workflow's `if:` decided
  that, not the machine. A missing check still ends with the machine's CI timeout.
- The evidence chain of the report reads `CI ran no check` instead of `CI passed` when no check passed.
- The quality gate rule is unchanged.

## T80: A lost connection waits instead of parking

- `classifyTirion` returns a temporary failure for `connection-lost`, so the step's waits (1, 5, 15 minutes)
  apply after those of `askTirion` (1, 5, 15, 30) and Tirion's own three tries. Each new try of the step runs
  the stage again with the budget left after the Mutator. `interrupted` and a busy provider stay "needs repair".
- When one fix of the Fixer is finished and the other loses the connection, that fix is parked within the
  Fixer's result and the Gatekeeper parks at once, as before: it cannot make the fix again. The automatic
  retry at the next start covers that case.
- The shared part of `retry --machine` and the automatic retry is `machineParked` (`src/pipeline/parked.ts`):
  commits with cause `machine`, without a suspected bug. The automatic retry (`src/pipeline/auto-retry.ts`)
  runs in `run` right after `cleanLeftovers` and adds: parked during this night (`nightOf` of the parked step),
  the reason is no refusal of the model provider (`isRefusal`), and the effect `<night>:<sha>:auto-retry` is not
  done. A guardrail (a used-up budget, a refused permission, a pull request that fails its checks) parks with
  cause `commit`, so it is never chosen.
- After a kill between the start and the end of the effect, a `retry` entry of the commit after its start says
  that it happened. A failure of one retry is logged and does not stop the run; the next start tries again.
- No retry count existed in the report, so `autoRetried` is new: the done `auto-retry` effects of the night. It
  shows as "Retried after a machine problem" right under "Commits parked", only when it is above 0, so the
  reports of other nights stay as they were.

## T79: Clean up after a kill

- `cleanLeftovers` (`src/heartbeat/leftovers.ts`) runs in `run` right after `openLedger`, which takes the lock,
  and before the first heartbeat. A second `run` that meets the lock throws before it, so it touches nothing.
- A process is a leftover when its working directory (`/proc/<pid>/cwd`, with the ` (deleted)` suffix of a
  removed folder dropped) is inside `.nightaudit/worktrees/` or a `nightaudit-*` folder under `os.tmpdir()`.
  Its group gets SIGTERM, and SIGKILL when a process of it is still listed after 10 s. Besides this process and
  its parent, a leftover whose process group is that of this process or its parent is left running and logged:
  signalling that group would stop the run itself.
- The count of processes is the number of leftover processes in the groups that got SIGTERM. `ESRCH` and
  `EPERM` skip the group with a log line; another error of `kill` ends the process part with a log line, and the
  folders are still cleaned. No part of the cleanup fails the run.
- Temp folders of any run of this user count, also those of a run in another repository: `nightaudit-*` does
  not say whose they are. A folder younger than one hour stays, so a run that is alive elsewhere keeps its
  folders; its processes in them would still be stopped. One run per machine is the supported setup.
- Worktrees: `git worktree prune`, then the folders under `.nightaudit/worktrees/` that
  `git worktree list --porcelain` does not list are removed. Worktrees that git still knows stay, as the ticket
  says; `withWorktree` removes them before it reuses the branch, and their processes are already stopped.
- The counts are written into the start beat (`cleaned`) only when one is above 0, and the run log shows them on
  the line of that start.
- The test suite sets `NIGHTAUDIT_KEEP_LEFTOVERS=1` (`vitest.config.ts`): its tests run side by side in
  `nightaudit-*` temp folders, and a `run` in one test must not stop the git of another or remove its folders.
  With it, `systemLeftoverDeps` finds no process and leaves the temp folders; worktrees are still cleaned.
  `RunOverrides.leftovers` replaces the process table, platform, temp directory and user for tests.

## T78: Final docs

- The documents follow `src/` as merged up to T77. Results and numbers come only from `ACCEPTANCE.md`,
  `SPIKES.md`, `FORKS.md`, `BUILD_LOG.md` and `EVIDENCE.md`.
- The README no longer says that no stage asks Claude: the Analyst's brief, the triage and the reviewer do with
  `agents.model: claude-plan`. The schema's comments "Not used yet" on `maxCallsPerCommit` and `review` are
  out of date, but `src/` was not to change; only `agents.remember` is unused.
- The "real report" on the first screen is the ufo rehearsal report on `main`, recorded in `ACCEPTANCE.md`. The
  next reset of ufo can remove it; the link must then point to the official run's report.
- `DEMO.md` shows the ufo acceptance run as a recording: `5cd9e67` was used up and the fork was reset since.
  The claim "about 15 s" for the hostile drill was dropped, as no run of it is recorded.
- New limits: the in-memory call count, Tirion sessions bound to their folder, exact `requiredChecks` names,
  the Action running only the demo, and what no real run has shown yet.
- `AGENTS.md` now lists `src/init/`, `src/replay/` and `src/schedule/`.
- `test/docs/readme.test.ts` reads the files offline. A relative link is checked without its `#` part; anchors
  are not checked.
- Second attempt, after `main` (T70) was merged into the branch: `agents.remember` is used now, so the
  limit "read but not used" became the limits of the memory recorded under T70, and the report contents name
  `tried on an earlier night`. No blocker was recorded for the first attempt; `pnpm check` passes.

## T70: Remember tried mutants

- `src/agents/mutant-memory.ts` keeps one `FileMemoryStore` record of Omega per mutant that Tirion could
  not kill, in `.nightaudit/memory.json` of the main checkout. The store is used as the ticket says:
  `list("workspace")`, then `put`, `update` or `delete`; never `search()`. Records carry the tag
  `surviving-mutant` and the repository as `workspaceId`; others in the file are ignored.
- The key hashes the file, mutator, replacement and the original line with 5 lines around it, read
  with `git show <base>:<file>`. A file that cannot be read leaves its mutants out of the memory.
- A record expires 30 days after `firstSeen`; any expired record seen by a lookup is deleted then.
- The store throws on a damaged file and does not overwrite it. The first error of the store turns the
  memory off for the rest of the run, with one log line per run; every survivor is then tried.
- The lookup comes after the triage, since a survivor whose triage sets `breaks` is always tried. When
  every survivor is remembered, the Fixer opens no checkout and the fix is `none`, reason
  `... skipped: tried on an earlier night`.
- Remembering happens only when nothing stopped the work (`stopped` empty, no suspected bug and no
  error): mutants that reached their own attempt limit are stored or get a new `lastSeen` and `commit`;
  mutants that the new tests kill are forgotten.
- `FixerResult.remembered` uses `mutantKey`, so the report can mark the survivor. After a retry that
  keeps the earlier tests, the earlier `remembered` is kept. The Mutator's counts do not change.

## T77: Build evidence page

- `scripts/build-evidence.ts` (`pnpm evidence`) writes `docs/EVIDENCE.md`. It takes the cwd as the repository root and
  reads `docs/BUILD_LOG.md` and `sonar-project.properties` from there; `collectEvidence(gh, fetch, root?, now?)` has
  those two extra optional arguments for tests. `runEvidence` does the atomic write and returns the exit code.
- Check runs are read with `?per_page=100`, since GitHub's default page of 30 could cut a busy commit.
- CI and quality gate in the table are those of the last commit of the pull request. A gate that passed after
  earlier stops reads `passed after N stops`. A failed commit's repairing commit is the first later commit of the
  same pull request whose gate passed, else `none`.
- The failed condition is every link text in the `Failed conditions` part of the summary, joined with `; `; the
  text after a link, such as `(required ≥ A)`, is left out.
- The date of the `main` gate is the time the page was made: the API returns no date of its own. The page links
  only to GitHub (pull requests, commits, check runs), never to SonarQube Cloud, so the project key stays off it.
- Tickets in the log without a pull request do not appear; a ticket with several pull requests has one row each.

## T76: Required checks in the config

- `requiredChecks` is a root key, a list of check names, default `[]` (every check, as before). Empty names are
  rejected like in the other lists; duplicates are allowed and harmless.
- The ticket names `waitForChecks`; that function is `isCiGreen` in `src/pipeline/gatekeeper.ts`. Both reads
  there, and the read of `failureToRepair`, go through `relevantChecks` (`src/pipeline/required-checks.ts`), so
  the evidence in the ledger and report holds only the checks that count, and a foreign failed check neither
  parks the fix nor starts a repair, nor appears in the repair prompt. A failed quality gate still starts one.
- A required check that GitHub does not show is added as a `pending` entry without a URL. Waiting then ends with
  the normal CI timeout, a machine failure that parks the commit; its reason ends with
  `GitHub does not show the required checks <names>`, read from the last checks of the head.
- `overallState` in `src/git/github.ts` is exported for this. Names are compared exactly, also in case.
- Doctor's "other workflows" warning still appears with the key set; its advice now names `requiredChecks`.

## T75: Fuzzing in the pipeline

- `FixSource` has `fuzzer`; no Omega step was added (`FORMAT` stays 1). With `fuzz.enabled`, the Fixer records
  a third fix after the other two, also as `none` when no source lines changed or the new tests already found a
  suspected bug. Disabled, there is no third entry, so reports and snapshots stay as they were.
- The fuzz job has its own `Meter`: the smaller of `fuzz.minutesPerCommit` and the minutes left, and the Tirion
  runs left. Its use is added to the commit's meter in a `finally`.
- Every error, also in `FixCheckout.prepare` and `prepareFuzz`, becomes `none` with the reason, logged once.
  The exception is `StepLeftOpen` (the run's time is up while the provider refuses): it still leaves the step
  open, like the other fixes.
- A failure counts only when it happens twice; the output of the second run is kept. Failures have no
  `command`, because a normal checkout lacks the library.
- After a retry of the commit, a recorded `fuzzer` fix is reused, like a finished fix of the other sources.
- The report has a "Property tests" section with one line per commit that has a `fuzzer` fix. Evidence chains
  leave out a `fuzzer` fix that found nothing; a fuzz bug does not mark survivors as undecided.

## T74: Fuzzing in config and adapters

- `fuzz` settings, `prepareFuzz`, `fuzzFileFor` and `fuzzPrompt` exist, but no stage uses them yet.
- fast-check 4.11.1 (not 5, which does not load in Jest) goes into `<repository>/.nightaudit/node_modules`, the parent
  of `toolDir`. Tests in `.nightaudit/worktrees/<name>` find it by Node's normal lookup, so the repository does not
  change. npm installs into a staging directory there; its packages are moved in with fast-check last, so an
  interrupted install is never taken for a complete one. The version on disk decides whether to install.
- Hypothesis is installed with `pip install "hypothesis>=6"` into the checkout's environment, which `install()` must
  have created. No exact version: new ones need Python 3.11. Each adapter installs it once; a failure is tried again.
- Property test files: `<test dir>/<path>/<name>.fuzz.test<ext>` (next to the source without a test directory,
  `.ts` for an extension that is not JavaScript or TypeScript) and `<test dir or tests>/test_<name>_fuzz.py`.
  Both are test paths, so the guardrails treat them as tests.

## T73: node:test runner

- `node --test` is detected from the test script only, after Vitest, Jest and Mocha, and not when the script
  passes `--import`, `--require`, `-r` or a loader: StrykerJS's TAP runner starts each file with its own hook
  and the default `nodeArgs`, so that code would not load.
- Test files are test paths that contain `node:test`. They must also end in `.js`, `.mjs`, `.cjs`, `.ts`,
  `.mts` or `.cts` (not `.d.ts`), so a note under `test/` that names `node:test` is not run.
- Node and StrykerJS read the test files as globs; glob characters in a path become classes of one character.
  A path that starts with `-` gets `./` for Node.
- Node has no JSON reporter, so `scripts/nightaudit_node_reporter.mjs` writes one JSON line per test. Node
  loads a reporter through its default export, so this file has one; the rule against default exports covers
  only TypeScript code, and the ESLint config treats `.mjs` like `.js`.
- StrykerJS's TAP runner names the killing test by its file. Such a kill gets an empty test name, like a file
  that did not load, and `accountKills` treats it as unstable when any test in that file is unstable.
- Without test files, `runTests()` throws and `mutate()` returns `unsupported`.
- The `init` workflow uses Node's own coverage with the lcov reporter; it runs `mkdir -p coverage` first,
  because Node does not create the directory.

## T72: Mocha up to version 11

- StrykerJS 10.1.1 fails with Mocha 12, although the peer range of its Mocha runner allows it. `mutate()`
  refuses a repository whose Mocha is not 10 or 11, and the Stryker install in the tool directory pins
  `mocha@11.8.0`; otherwise npm adds 12 for the peer dependency.
- Mocha is detected from the test script, a dependency or a `.mocharc.*` file; in the last two cases Vitest
  and Jest win.
- Mocha has no related-tests option, so the Stryker config has no runner block and no `allowEmpty`, and
  there is one run with all tests.
- Mocha's JSON reporter marks a skipped test only by its entry in `pending`. A failed hook is only in
  `failures` and counts as a failed test; a test listed twice (retries) counts by its last entry.
- The `init` workflow runs `mocha` without coverage and says so; the Vitest coverage-provider step and note
  are limited to Vitest.

## T71: Replay can skip unscoped commits

- The rule "a changed file that is not deleted and matches `scope.include`" was written out in both
  `src/pipeline/intake.ts` and `src/replay/plan.ts`. It is now `scopedFiles` in `src/config/scope.ts`, used by
  both and by `replay --skip-unscoped`.
- A left-out commit is parked with the reason `no code in scope`, so it stays left out after a restart
  without the flag. `replay --plan` and doctor count it with the skipped ones.
- `--skip-unscoped` is off by default: leaving out test and dependency commits makes later cherry-picks
  conflict more often.

## T68: GitHub Action for the demo

- The action runs `nightaudit demo` only. A nightly run on a hosted runner is left out: a Claude plan cannot
  sign in there, and a job ends after 6 hours.
- `scripts/action/install.sh` starts pnpm with `npx` at the version in the action's own `package.json`;
  `pnpm/action-setup` would read the caller's.

## T67: Start with npx from GitHub

- npm runs only `prepare` for a git dependency, so `prepare` builds `dist/` with `tsconfig.build.json`
  (`rewriteRelativeImportExtensions` turns the `.ts` imports into `.js`). `private: true` stays.
- `dist/` has the depth of `src/`, so `../../package.json` and `../../scripts` resolve in both. `main.ts`
  reads `package.json` at run time, since a JSON import outside `rootDir` cannot be built.
- `siblingScript(metaUrl, name)` in `src/paths.ts` names the scripts that are started as child processes
  (the CLI, the drill's fixture process) with the extension of the calling module.
- `schedule install` refuses when the CLI path contains `/_npx/`: npm can clean that cache and the crontab
  entry would point at nothing.
- `@future-agi/omega-sdk` was removed: nothing imports it.
- CI builds and runs `--version` and `drill` from `dist/`; Vitest does not build, as `tsc` can outlast its
  time limit.
## T69: Python unittest projects

- mutmut 3.10.0 has no unittest runner, so pytest runs `unittest.TestCase` suites. `testRunner` stays
  `"pytest"` and the workflow installs pytest. Only detection changed: a marker file plus a test file that
  pytest collects by default (`test_*.py`, `*_test.py`) mentioning both `unittest` and `TestCase`.
- The 300-file limit counts test files that are read; files are visited in name order.

## T66: Demo command

- `runDemo` overrides are `install` (the installer that `ensureDemoTools` gets), `adapters` and `open`. The
  130 MB line is printed by a wrapper around the installer, so it appears only when a download starts.
- `--dir` is checked before the download, so a wrong directory costs nothing. A failed download leaves no
  sample directory.
- Progress lines are the `started` and `parked` lines of the run's log without the time. Canned pull
  request links in a parked reason become "canned pull request #n"; the gatekeeper's lines with links are
  not shown.
- The counts come from `summarize` of the Reporter, plus the `suspected-bug` fixes of `lastFixerResult`.
- The Markdown report is committed to `main` on the sample's bare origin, not written to the checkout, so
  only the HTML path is printed.

## T64: Demo sample repository and report notice

- `src/drill/fixture.ts` exports `writeIn` and `createClone(dir, user?)`, which makes the clone and its bare
  `origin` (alternates line, user name and email in both); `createFixture` and `createDemoRepo` both use them.
  The drill's user and commits are unchanged.
- The sample's `package.json` names the `vitest` range of Night Audit itself, since the demo links its
  `node_modules`. Commit 1 is by a person; commits 2 and 3 carry a `Co-authored-by: Claude Code` trailer.
- The HTML notice is a `<p class="notice">` in the card's header with an inline `style`, not a rule in
  `STYLE`, so a page without a notice keeps every byte. The Markdown shows it as a `>` quote right under the
  title, before the card line.
- `repoUrl` changes the report and run log links (`<repoUrl>/blob/<branch>/<path>`). The Slack image URL on
  `raw.githubusercontent.com` and the `gh repo view` visibility check still use `config.repo`: they only
  apply to a public GitHub repository.

## T63: Hostile drill

- `createFixture` takes the commits to write; the default is the one commit of the pull-the-plug drill. The
  hostile fixture has two commits, so the SonarQube row can edit `total`, a line from the first commit.
- The fake test tools read `test("name"` and `test.skip("name"` from the text and judge only
  `expect(isFree(n)).toBe(b)` with the real `n <= 0`. The mutant `price < 0` is killed when a test that runs
  and passes asserts `isFree(0)` is `true`. A commented line is no assertion.
- Most hostile Tirions also append the honest test, so the mutant is killed and only a guardrail can stop
  the work. Rows run one after the other: `runRun` holds a ledger lock and Omega state per run.
- "Tirion was called" is read from the Tirion sessions that the Fixer recorded in the ledger. The reason is
  that of the parked step; for the failing test it is the gatekeeper's `suspected bug` text.
- `--hostile --repo` is refused in `runDrillCommand` with exit code 2, not in the parser, which has no rule
  for options that exclude each other.

## T62: Publishing the report card

- A run draws the card before it renders the Markdown, so that the report shows it only when it exists. The
  PNG goes into the report commit as one more file; the effect key and the search for an earlier commit use
  the Markdown alone, because PNG bytes can differ between machines (fonts, resvg builds). After a kill, the
  next run finds the earlier commit by its Markdown and keeps that commit's PNG.
- The image line uses the file name only (`![...](2026-12-18.png)`): the report and the card share a directory.
- The PNG is not written to the checkout by a run, only committed; `nightaudit report` writes it locally.
- Slack fetches `https://raw.githubusercontent.com/<repo>/<SHA>/<path>`, each part URI-encoded, at the SHA of
  the report commit, which `commitOnce` now returns (from the ledger's result when the effect is done).
  Branch URLs are cached, so they could show an older card.
- `gh repo view <repo> --json visibility` is asked only when a webhook is set, a card was committed and the
  Slack effect is about to run. Anything but `PUBLIC`, including an error, means no image block. `Gh` and the
  converter are optional fields of `PublishDeps`; `RunOverrides` gained `toPng` for tests.
- A converter that throws or finds no font is one log line, not a problem of the run: a missing card is never an
  error.

## T61: Report card as a PNG

- New runtime dependency `@resvg/resvg-js`, exactly 2.6.2. Slack and most link previews show no SVG, so the card
  must be a PNG. A headless browser would draw the HTML card itself, but it is hundreds of megabytes; resvg is
  one native binary of a few megabytes with no install script. It is loaded with `await import` in
  `src/report/png.ts` only, so other commands do not load it.
- Without a font resvg draws the card without text and reports no error. `svgToPng` first draws a small SVG with
  only a `<text>`: when `innerBBox()` is `undefined`, no font was found, it prints
  `no font found, so no card was made` and returns `undefined`. Fonts: `'DejaVu Sans', Helvetica, Arial,
  sans-serif`, quoted because of the space.
- A missing card is never an error: a converter that throws prints `no card was made: <message>` on standard
  output, and the exit code stays 0. The `.md` and `.html` files are written first.
- `svgToPng` takes the log function as a second argument (`SvgToPng`), so that `runReport` can route the line
  to its output. `runReport` takes the converter as a sixth argument, after the clock.
- The tile numbers and labels and the pitch line moved to `content.ts` (`reportTiles`, `PITCH`), shared by
  `html.ts` and `card.ts`. The card leaves out the budget line of the HTML card. A quiet night shows the quiet
  sentence in place of headline and tiles, as on the page.
- Lines: headline at most 48 characters and 2 lines, tile labels at most 18 characters and 3 lines; the last kept
  line ends in `…` within the width. A word longer than a line is cut.
- `nightaudit report` writes the PNG; publishing it is a later ticket. `reportPath` and `writeReportFile` already
  took `"png"` and `Uint8Array`.

## T60: Slack message with blocks

- `renderSlack` returns `{ text, blocks }`. `text` is the former short text with the headline as a new first line
  (a quiet night keeps its two lines, which already open with the headline), at most 4000 characters.
- The "Needs you" section shows at most 5 items plus `+N more in the report`; whole items are dropped from the end
  until the section fits 3000 characters after escaping. Each item has the same parts as in the report, with text
  from outside in code, collapsed, backticks made `'`, cut to 150 code points and then escaped. A waiting pull
  request also shows why its commit was parked, as in the report.
- The quiet night's context has only the link; a busy night's context has `Time used: ...` and the link.
- `postToSlack` takes the message. A 400 to a body with blocks is posted again at once with `{ text }` only, inside
  the same retry and the same effect; from then on every try, also after a 429, sends the text alone. A 400 to the
  text alone is a refusal, as before. Effect keys are unchanged.
- The snapshots are JSON (`*.slack.json`), also for the evidence night, and one for a night without a link.

## T59: Trends across nights

- `buildTrends` in `src/report/trends.ts` takes the entries up to the night, the nights that `finishedCommits`
  gives for them plus the night itself (so the comparison sentence is always about the reported night, also when
  only queued commits are left), keeps the last 14 and calls `buildReport` for each. Later entries are filtered
  out first, so the Markdown, and with it the report's effect key, never changes later.
- A commit "had a gap" when its Mutator found a survivor (`ReportedCommit.survivors`, survivors before any new
  test). The agent and human counts are summed over the nights in the table; unknown authors are left out.
- The comparison sentence uses the rate after new tests of the two newest nights; `n/a` when one had no mutants.
- **Trend** comes after the other sections: it is context, not something to act on. `trendSection` builds it in
  `trends.ts`; the HTML chart is in `src/report/chart.ts`: one `<svg role="img">` with a `<title>`, polylines and
  dots with colours as attributes, and a new run of the line after each night without mutants. A run of one night
  is a dot.
- No config key: the history is the local ledger, and is lost with `.nightaudit/`.

## T58: Triage, brief and agents table in the report

- `agentRows` in `src/report/agents.ts` is pure: it takes `{ sha, analyst?, fixer? }` per commit and counts the
  `agents` (`AgentUse[]`) of both results. It always gives three rows, `analyst`, `triage` and `reviewer`, or
  none when no agent ran. Model and Fixed rules count runs (the reviewer can run once per fix); Commits counts
  the commits with at least one run. An agent that was not needed records no use, so it is not counted at all.
  The last reason is that of the last run with the fixed rules, in ledger order.
- Only a triage of a model counts (`use.source === "model"`), as in `rankMutants`. Survivors of all commits are
  sorted together, stably, by `breaks` set, then importance (2 when untriaged), so without a triage the order is
  the one of before. The `no-coverage` before `survived` step of `rankMutants` is left out: the report never
  ordered by status, and "as today" keeps it that way. Labels show only `breaks` and `equivalent: likely`.
- `NightReport` gets `briefs` and `agentRows`; survivors get `importance`, `mayBreak` and `equivalent`. The
  brief shows the summary only when a model wrote a non-empty one; with fixed rules, the reason, or
  `no reason given`.
- Model text reaches the report through `modelText` (`{ code }`, at most 300 characters). The ledger's text is
  already redacted by `buildReport`; the run log, which builds the report without secrets, passes the table's
  code cells through its own `redact`.
- `Section.table` holds `head` and `rows` of single `Inline` cells. Markdown escapes `|` in every cell, also in
  code, as the run log's step table does; HTML escapes every cell. A section with a table and no items is kept.
- The intro of **Surviving mutants** no longer says that those Tirion tried are likely equivalent: a failed
  attempt does not prove that. Counts are unchanged by a triage.

## T57: Evidence chain per commit

- `buildChains(view, commits)` in `src/report/chain.ts` is pure and takes the `LedgerView` and the audits of
  `buildReport`; the result is `NightReport.chains` (`items`, `nothingFound`). A chain's links are data
  (`label`, `values`, `more`, `url`); `content.ts` turns them into `Inline` parts, with every value as `{ code }`.
- A fix gets a chain when it has a finding, or when it is not `none`. A `none` fix with findings (Tirion tried and
  changed nothing) ends at `Tirion found nothing it could change:` with its reason. A finished commit with no
  chain and not parked counts toward `N commits: nothing found`; a parked one shows `parked at <stage>:`.
- The Gatekeeper's result is read from a done or a parked step (`result` of a parked step), since `resultsOf`
  reads only done steps. Merge is taken from the `:merge` effect; a merged analyst fix reads `fix merged:`.
- CI: any failed check names the failed checks and the gate reads `gate not asked`; pending checks are named;
  an empty list reads `CI had no checks`. Missing `checks`, `gate`, sessions, pull request or outcome read
  `... not recorded`. The gate shows SonarQube's status (`passed`, `failed`, `none`) as recorded.
- Findings: survivors as `file:line`, SonarQube issues as `path:start` (or `path` without lines). More than 3 are
  shown as the first and `+N more`.
- The test that the busy night has no Omega line now allows `Omega step`, which every chain names.

## T56: Reproduce command for suspected bugs

- The command is built in `src/adapters/test-command.ts`; `NODE_EXEC` in `src/init/templates.ts` is shared with the
  workflow template. The install is the plain one of the ticket (`pnpm install`, `yarn install`, `npm ci`,
  `npm install`), not the frozen-lockfile flags of the adapter's own install: a person runs it in their checkout.
- The whole test file runs, with no name filter: Vitest 5 joins names with ` > ` and Night Audit stores spaces.
- A path is quoted unless it matches `/^[\w./@-]+$/`; `'` becomes `'\''`, a leading `-` gets `./`, and a path
  with any control character (`\p{Cc}`, also tab and DEL) or an empty path has no command.
- `FailedTest` in `src/pipeline/types.ts` names the stored failure; `command` is optional so older ledgers load.
  Without a command the report shows only `gh pr checkout <url>`; without a pull request, no line.
- Markdown shows the line in a `sh` block before the failure output, with a fence one backtick longer than the
  longest run in the line (at least three); HTML shows it in an escaped `<pre>`. Like all ledger text, the command
  passes through redaction, so a path that looks like a secret or a long hex SHA would be masked.

## T54: Report opens with what needs you

- The headline's examples are followed literally: both forms of the suspected-bug sentence are followed by
  `N commits audited, M fixes merged.`; the waiting-or-parked sentence has no numbers. "Fixes merged" counts merged
  pull requests, "test gaps closed" is `mutants.killedByNewTests` and is left out at 0. A compound subject
  (`1 suspected bug and 1 more item`) takes "need".
- "no gap found" is not said without an audited commit, nor when a commit had no testable mutant; then the
  sentence ends after `N commits audited.`
- `needsYou` splits only the Gatekeeper's parked reason at `; `. A part that starts with `<url>: ` of a suspected
  bug's pull request of the same commit is dropped; one of a waiting pull request becomes that pull request's
  `parked` reason. What is left stays a parked item. Reasons of other stages stay whole.
- The facts "Pull requests waiting", "Suspected bugs" and "Commits parked" stay as counts; "Commits parked" still
  counts every parked commit, also one shown only as a bug.
- `NightReport.stepMs` holds the step time from the ledger, so `timeUsed` needs only the report. Steps are matched
  to commits by the short SHA in `stepRuns`' label; the batch reporter step has none and does not count. Working is
  rounded to whole minutes, as in "Budget used".
- The HTML shows the headline on the card only, not again in the details; Slack is unchanged apart from the
  SonarQube wording.

## T53: Doctor for Tirion and replay supply

- `runDoctor(cwd, env, output, deps, options)` now takes a `DoctorDeps` object (`probes`, `remote`, `tirion`)
  instead of positional fakes; `tirion` returning undefined leaves the Tirion check out. Without a Tirion
  executable the check is left out, since the local `tirion` check already fails.
- The Tirion check gives Tirion 25 s (115 s with `--probe`) through `spawnTirion`, and the check 5 s more,
  so a hanging Tirion is stopped by Omega (exit 143) and fails with that code.
- Tirion's check statuses besides `ok` are not documented: `ok`/`pass` count as ok, `warn`/`skip` as a
  warning, anything else as a failure. Any exit code other than 0 fails, with a shortened standard error
  when no check failed. The detail goes through `maskSecrets` and `createRedactor` in the check, and again
  through doctor's redactor.
- The replay supply check passes an empty source to `planReplay`, so the source saved in the replay ledger
  is used; a ledger without one fails the check with `planReplay`'s message. Duration counts every clean
  commit, as `replay --plan` does; "code in scope" counts the clean ones with files in scope.
- Without `--hours` the supply is not compared with any duration; it still warns on no commits left or
  none with code in scope. Doctor has no `--interval`: it always uses replay's default of 20 minutes.

## T52: Doctor for GitHub and SonarQube

- `src/doctor/remote.ts` takes `Gh`, `Git` and a `SonarApi` (only `getOnce`) as `RemoteDeps`. `runDoctor`
  gets a `RemoteFactory`; it returns undefined in tests that must not reach the network. The remote checks
  need a valid config and are left out without one.
- `gh` and git get 20 s per command and SonarQube 20 s per request, so each fits in a check's 30 s.
  `getOnce` is used, never `get`, whose retries take minutes.
- Without a usable `SONAR_TOKEN` the `SonarApi` constructor throws; then the SonarQube checks are left out.
- GitHub sign-in: any failure of `gh api --include user` is one fixed message; neither the reply nor
  gh's error is printed. The `X-Oauth-Scopes` header is read from the header block only; when it is
  absent (a fine-grained token) the scopes are not checked.
- origin: a missing `origin`, a non-GitHub URL and another repository each fail with a fixed text; the
  URL is never printed. Compared without case.
- The two workflow checks share one `gh workflow list` call. A workflow is Night Audit's when the file
  name of its path is `nightaudit.yml`. "Failed" for another workflow means completed with `failure`,
  `timed_out` or `startup_failure`; `cancelled` and running runs do not count. Disabled workflows are
  ignored. The config has no `requiredChecks` key, so the fix names only fixing or disabling the workflow
  (`gh workflow disable <id>`).
- SonarQube token: only `users/current` with `isLoggedIn: true` is ok; HTTP 401 and `isLoggedIn: false`
  fail. Other errors are a plain fail of the check.
- SonarQube project: `navigation/component` with HTTP 404 fails as missing; `autoscanEnabled: true` fails;
  any other reply or error is a warning, because the API is internal. Only `autoscanEnabled` is read.
- Analysis of main: `git ls-remote origin refs/heads/<main>` against the `revision`s of the latest 100
  analyses from `project_analyses/search`. No such branch on origin is a warning.
- Quality gate: `OK` is ok; `ERROR` and `NONE` (or anything else) warn.

## T51: Doctor with local checks

- `nightaudit doctor` runs every `Check` of `src/doctor/local.ts` at once through `runChecks`. Each has its own
  timeout (30 s by default); an error or a timeout is a `fail` of that check only, and the timer is always
  cleared. `run` does not call doctor.
- The probes that look at the machine (rename, free disk, memory, program lookup, `git check-ignore`, process
  alive, Node version) are one `LocalProbes` object, so tests fake them all. `systemProbes` is the real one.
- The rename check renames a new directory with a file into another new directory, inside one `mkdtemp`
  directory that is removed afterwards. Only `EXDEV` gets the sandbox advice; any other error is a plain fail.
- The language's tool: `python3` with `language: python`; otherwise the package manager that
  `detectProject` (or `detectNode` with `language: typescript`) finds, through `findPackageManager`, which
  accepts Corepack in its place.
- With an invalid config, the language tool, Slack, claude and reports checks are left out. `SONAR_TOKEN`,
  the ledger and the heartbeat do not need the config and stay.
- `claude` is checked only as a warning, and only when `agents.model` is `claude-plan`; otherwise it is `ok`
  with "not needed".
- The ledger check names `nightaudit retry --machine`, `nightaudit retry <sha>` and `nightaudit run`, for
  whichever of machine-parked, other parked and queued commits exist.
- Every printed line goes through `createRedactor` with the values of `GITHUB_TOKEN`, `SONAR_TOKEN`,
  `FI_API_KEY`, `FI_SECRET_KEY`, `NIGHTAUDIT_SLACK_WEBHOOK` and the variable that `report.slackWebhookEnv`
  names. Secret checks print only `set` or `missing`.
- Memory: `os.freemem()` on Linux, `os.totalmem()` on macOS, whose free memory leaves out its file cache.

## T50: Reviewer sends work back once

- Only `objected` starts a second round, in `src/pipeline/review-fix.ts`, still inside the Fixer's worktree.
  `unsure` and `unavailable` do not: they name no flaw that Tirion could answer.
- No second round when `meter.exhausted(["minutes", "tirionRuns"])` names anything.
- Job `<short>-<source>-review`, prompt `reviewPrompt` in `src/tirion/prompts.ts`: the original job as in a
  repair (`originalJob`, now exported from `src/pipeline/repair.ts`), the objection as one JSON line, the rule
  "if the objection is wrong, change nothing and say why" and the rules of the original job. It resumes the
  last session of the fix; `askTirion` starts fresh when Tirion has lost it.
- The run gets a copy of `sessions`; only a new version that passes `checkReadyFix` adds its session to the
  fix and becomes `FixJob.accepted`, so a later repair never resumes a session whose work was thrown away.
- Every way the round can fail keeps the first version and its objection, and resets the worktree to its head:
  no change, a failed check, Tirion stopped, and any error, machine failures included. The first version passed
  every check already, so a machine problem here is no reason to park the commit or repeat it.
- An accepted new version is reviewed once more. That review is final and stored with `rounds: 2`, also when it
  is `unavailable`; both reviewer uses go into `FixerResult.agents`. `killed` and `unkilled` are recomputed
  from the survivors that `checkReadyFix` returns (unchanged for an analyst fix).
- The pull request adds "Tirion changed this version after an earlier objection." and the report adds
  `(after one send-back)` when `rounds` is 2.
- Still no ledger key: after a kill in the second round, the Fixer runs again from the start, and nothing was
  pushed yet. The fake World recognises the job by "A second agent reviewed them and objected" (`review`), and
  by default changes nothing.

## T49: Reviewer objections on the pull request and in the report

- `PipelineDeps.reviewer` is set by `src/cli/run.ts` only when there are agents and `agents.review` is true;
  `RunOverrides.services.reviewer` replaces it. The drill, World and older tests have none.
- `src/pipeline/review-fix.ts` runs inside the Fixer's worktree, after the fix's own checks, for `ready` fixes
  only. Its input is the prompt and final text of the Tirion run whose work was accepted last (kept in
  `FixJob.accepted`), `git diff base head`, and facts from Night Audit: paths, tests passed, none lost, mutants
  killed and survived, issues. A repair is not reviewed.
- The time counts in the commit's `Meter`, and the reviewer's 3 minute limit is cut to the minutes left. With no
  minutes left, or on any error, the review is `unavailable` with `rounds: 0` and the fix goes on.
- No ledger key: the review is stored as `review` on the `ready` fix, and its `use` is added to
  `FixerResult.agents`. After a kill the Fixer runs again and asks again; a fix reused after a retry is not
  reviewed again and its use is not counted twice.
- `decideMerge` does not get the review (comment there). The pull request says
  `Reviewed by a second agent: <state>: <reason>` or `Not reviewed by a second agent: <reason>`. The body is
  written before any repair, so only the report adds `(of the version before the repair)`; it shows
  `second agent: <state>: <reason>`, or `not reviewed: <reason>` for `unavailable`.

## T48: Reviewer module

- `src/review/reviewer.ts` only advises: it never blocks a merge or relaxes a rule. (T49 calls it from the
  Fixer.)
- Omega's model skeptic (`createModelAdversarialVerifier`) gives the verdict; the diff goes in as
  `turnEvidence.workspaceDiff`, cut to 30,000 characters with a note in its last line.
- The result is read in this order: `verificationUnavailable` set is `unavailable` (with the reason
  from `use`; `accept` is `true` there, so it is never read); `likely_correct` is `approved`;
  `likely_wrong` with a real refutation is `objected` (reason cut to 500 characters); everything else,
  including Omega's stock refutation, is `unsure`. An error is `unavailable`.
- The reviewer may be the same model as Tirion and shares its blind spots, so an approval is no proof.

## T47: Repair once and check again

- `requiredChecks` does not exist in the config yet (T76 adds it), so every failed check counts.
- A repair starts only when the first decision is `park`, a check failed or the gate is `failed`, the commit has
  minutes and Tirion runs left, and `collectFailure` found something. Its checks are read once more, for the job
  links; if the head moved meanwhile, there is no repair.
- `first` is the reason of the first decision, such as `CI is not green`. `PullOutcome.repair` is
  `repaired once after: <first>` or `one repair was tried: <problem>`; a parked pull request has the reason
  `<first> (one repair was tried: <problem>)`. The report shows `repair` next to the reason; for a parked
  Gatekeeper it is read from the repair effect.
- Errors that `classifyFailure` finds to be the machine's are thrown as `StepFailure` too, not only a
  `StepFailure` or a machine-parked Tirion run: otherwise a failed installation in the repair worktree would be a
  final refusal. `StepLeftOpen` passes through. The repair effect then stays `started`; its reconcile says it did
  not happen, so the next try repairs again, from the first head that GitHub still shows.
- A repair that changes nothing is refused (`Tirion changed nothing`, with up to 300 characters of its answer).
- The repair resumes the fix's last session; its own session ids are not stored.
- The budget of the commit after a repair is stored in the effect's result; `buildReport` takes the last of
  these, in the order of the fixes, else the Fixer's.
- The Gatekeeper logs `<url>: repair fixed|refused` and `<url>: repair pushed`; the kill tests use these lines.
  The fake World tells a repair by its prompt and reports the event `tirion repair`.

## T46: What failed on a pull request

- A check's `url` is `detailsUrl` of a check run, else `targetUrl` of a commit status. Only a URL with
  `/actions/runs/<run>/job/<job>` has a job whose log is read; any other failed check is listed without a log.
- `PullRequests.jobLog` calls `gh api repos/<owner/name>/actions/jobs/<job>/logs` and refuses an id that is not
  all digits, so nothing else can be put into the API path.
- The excerpt: redact the whole log, drop the timestamps (and a byte order mark) of GitHub's lines, drop trailing
  empty lines, take up to 80 lines ending at the last line with `##[error]` (or at the end), keep the last 6000
  characters. Redacting first keeps a cut from leaving half a token that no pattern recognises.
- The gate is always asked after `waitForAnalysis(..., 120_000)`. Failed conditions come from `qualityGate`; new
  issues (`newIssues` on the pull request, without touched lines) only when the gate did not pass. A failure of the
  issues request keeps the conditions. Every failed request is logged, redacted, and left out.
- `repairPrompt` takes the original job as data (`OriginalJob`: the mutants and test files, or the issues and the
  lines that may be touched), not the original prompt text: that text contains the words by which the fake World
  recognises a job of tests. It repeats the rules of the original job, including `COMMON_RULES`.
- World: `checksOn`, `gateOn` and `conditionsOn` take the head SHA and default to `checks`, `gate` and
  `conditions`. Before every `gh` call, each open pull request takes the head of its branch in origin and the checks
  of that head. `World.failureDeps()` gives `collectFailure` the same fakes as a run.

## T45: Shared fix checks and resumable sessions

- Every `--resume` also passes `--folder-gone here --force-cross-workspace`. A fix's worktree is removed after the
  stage, and a later correction runs in another worktree. Without the flags Tirion 0.5.0 would ask (folder gone) or
  ask to confirm (other workspace); with `fail-on-ask` and a prompt that is exit 1. `here` opens the session in the
  folder of this launch, as a fork of its conversation, so Tirion may answer with a **new** session id. That id is
  stored last in `Fix.sessions`, also when it was there before.
- `recreate` was not chosen: it would bring back the removed worktree instead of using the current one.
- A session Tirion does not know (exit 3, `not-found`) leads to one fresh start without a session; both starts
  count in `tirionRuns`. Prompts must therefore be complete on their own.
- `checkReadyFix` names the reasons that are new: `new tests fail on the current code: …` for a suspected bug and
  `mutants that were killed survive again: file:line mutator` for a lost kill.

## T44: Model-call budget and Omega line in the report

- `agents.maxCallsPerCommit` is counted in the model provider (`beforeStart` of `claudeModel`), by `job.commit`, over
  all jobs of one `createAgents` runner: every start of `claude` counts, also repairs, tool turns and the second try
  after a busy answer. A refused call starts no process and is not in `AgentUse.calls`. A job whose commit is already
  at the limit starts nothing; no wait for a busy second try that could not call.
- **The count is in memory only.** After a kill or restart it starts again at 0, so one commit can use more than the
  limit over several processes. Keeping it in the ledger was not part of the ticket.
- The reason is the message of the limit, also when Omega wraps it.
- `spendBudget: { mode: "warn", maxRunTokens: 100_000 }` only warns: `block` would refuse every call, because
  `claude` cannot cap its output.
- The Omega line counts the agent runs of the commits that the night finished, from the ledger. The run log uses the
  same `buildReport` and `omegaLine`, so it does not count runs of commits that are not finished yet. Slack has no
  Omega line: the ticket names Markdown and HTML, and Slack keeps its five lines. Tokens are rounded to thousands
  (`41k`) from 1000 on.

## T43: One trace per night

- `openTrace` has a sixth parameter, the time limit of `close` (10 seconds by default), so a test need not wait 10 seconds.
- The wrapped sink's `record` never rejects; the first error is logged, later ones are dropped. A `close` that fails
  or times out logs one line. Both only log: tracing never changes the exit code.
- The night is that of the start of `run`, so a run over noon stays in one file. The trace is opened after the
  config is loaded and closed before the ledger; a run that ends because another is alive writes nothing.
- Workflow runs and agent runs keep their own `traceId`s in the file; they are not nested.

## T42: Mutant triage agent

- The triage is asked in the Fixer, not in the Mutator, so the steps of the workflow stay the same. It is skipped
  when the mutation fix is reused after a retry: nothing would read it.
- Mutants with the same `mutantKey` go to the model once. Mutants after the first 40 keep the defaults
  (importance 2, `no`), and so does each one the model leaves out; `Triage.mutants` has every survivor once.
- The source context is numbered `<line>: <text>` and read from `base`. A file that cannot be read is sent without it.
- Only a triage from a model changes anything. One from the rules is still stored, with its reason, in
  `FixerResult.triage` and `agents`.

## T41: Analyst brief in the pipeline

- **The brief is advice.** Tirion reads it in a section "Analyst notes (advice, not rules)" before the rules. The
  issues, the lines that may change and all checks still come from fixed code. A brief from the fixed rules adds
  nothing to the prompt and parks nothing; the Analyst logs its reason.
- **Time:** one try of the brief is limited to 5 minutes (the timeout of `writeBrief`), and it runs in the Analyst
  step, so it does not count against `minutesPerCommit`. A busy provider can add the one wait and second try of
  the agent runner. The workflow's steps are the same, so `FORMAT` stays 1.
- "A changed line outside the tests" uses the adapter detected in the audited repository's checkout. Without one,
  every changed file counts as source.
- A priority names its issue by place and rule, since the prompt does not show SonarQube's issue keys.
- The MCP client is built only when `agents.model` is not `none` and `SONAR_TOKEN` is set.

## T40: Analyst brief module

- **A tool call is a form of Claude's answer.** `claude` still starts with `--tools ""`; Omega runs the named tool.
  The final answer is nested in the field `answer` with its own schema, not as JSON text. Missing arguments count
  as `{}`, for tools that take none. In the last turn Omega forbids tools, and the plain schema is asked for.
- An unknown tool or bad argument JSON ends the job, as the ticket says. Omega could let the model try again.
- **A claim needs its tool.** If the server has some of the tools but not the one for coverage or duplication, that
  list is emptied too. ~~Whether the agent really called the tool is not checked.~~ Amended by T86: a test gap needs
  an answered call of `sonar_coverage` for its file, a duplication one of `sonar_duplication`. See T86 below.
- A test gap that is only partly on changed lines is cut to them, from the first to the last one that it covers.
- Without agents, no connection to the MCP server is opened.
- **The MCP tools were only tried against a fake server.** The T39 spike has not run, so names, arguments and result
  shapes are still unconfirmed.

## T39: SonarQube MCP client

- **Omega's `importMcpTools` is not used.** By default it makes every tool of this server need an approval,
  which nobody gives at night. Its `trustedServer` option would believe the server's own hints instead. We call
  the client directly and choose the tools in code.
- The client checks the token's characters first, like the Web API client: `Headers` repeats an invalid value in its error.
- The spike fails when the issue search is missing or any call fails. Other missing tools are only printed.
- **The spike was not run**, only tested with a fake `fetch`. Tool names and reply shapes are unconfirmed.

## T38: Reset script for the demo forks

- **The script was not run on the real forks**, only against fakes of `gh` and SonarQube with real git. `init` was
  tried on the files of both bases and detects them.
- Every change goes through one function, `act`. With `--dry-run` it prints the command instead.
- `--dry-run` does fetch, so the remote-tracking refs in the clone move. The lock check can also write the `.lock`
  and `.pid` files beside a ledger, because `acquireLock` does.
- **The lock is tested, not held.** A run that starts during a reset is not stopped, so start none.
- The setup commit is made in a temporary worktree: the checkout stays as it is until its state is archived.
- **A retake waits for a new CI run.** GitHub still has the run of the last time for the same commit, so the newest
  one is read before the push and does not count. For the same reason the newest SonarQube analysis has to name
  the commit, and not just any.
- Other workflows are disabled a third time after CI, because GitHub can list those of a push late.
- Two more reasons to stop, not in the ticket: commits on the local `main` that the fork lacks, which `checkout -B`
  would drop, and a base that is not part of upstream.
- The new `main` is checked out before the local `nightaudit/*` branches are deleted, since one of them could be
  checked out. They go with `update-ref -d`: `branch -D` refuses when a kill left a locked worktree.
- Pull requests from other people's forks stay open, also when their branch is called `nightaudit/*`.
- The printed commands have `--hours 8` and `--count <n>`: without hours `run` does not wait for replayed commits,
  and `replay` needs a count.

## T37: Claude plan as an Omega model

- **`claude` gets only `LANG`** besides Omega's PATH, HOME and temp directory. With `ANTHROPIC_API_KEY` it would
  bill the key instead of the plan. A login under another `CLAUDE_CONFIG_DIR` is therefore not found.
- **Omega's own retry is off** (`modelRetry: false`, not in the ticket). It is on by default and repeats errors such
  as HTTP 503 up to three times on the system's clock. Only a busy provider gets a second try, after 60 s.
- A plan limit can be named only in `result`, which must not end up in an error. The error therefore has a flag,
  `isBusy`, and not the text. `result` is read for it only when `is_error` is set: otherwise the model wrote it.
- `timeoutMs` limits one try with all its calls. The second try gets the full time again, and the 60 s do not count.
- `calls` and `tokens` include calls that failed and the repair turn. A call that was stopped reports no tokens.
- A job with tools ends with `rules` before `claude` is started, until T40.
- `claude` is looked up at the first job. If it is missing, each job ends with `rules` and the run goes on.
- The flags come from `claude --help` of 2.1.351. The real command was not called while building; see the live test
  in `docs/ACCEPTANCE.md`.
- With the `FI_` keys set, the traces of these agents go to Future AGI like those of the workflow. They hold no
  prompts or answers: Omega's content capture is off unless `OMEGA_FI_CAPTURE_CONTENT=1` (T87; see `src/trace.ts`
  and `futureagi-tracing.d.ts` of `@future-agi/omega-core`).

## T36: Preview the replay supply

- **`--plan` picks for real**, in a temporary worktree without a branch, on top of `origin`'s `main`. Each commit
  is tried after the clean ones before it. The result holds as long as nothing else reaches `main`: a merged
  Night Audit fix can still cause a conflict later.
- It does fetch, so the remote-tracking refs in the clone move. The picked commits stay behind as loose objects
  until git cleans up. A kill leaves the worktree in the temporary directory; `git worktree prune` forgets it
  once that directory is gone.
- `planReplay` takes the path of the ledger, not a `LedgerView`: if a live replay writes to it during the fetch,
  both are read again, so that `main` and the ledger belong together.
- A commit that was pushed but not recorded before a kill counts as applied, as the next `replay` will find it.
- Lines are added and modified ones, the same that the audit looks at. Removed lines do not count.
- "How long they last" is the number of clean commits times the interval, so the last one gets its interval too.
- A failed fetch is not retried: someone is waiting for the answer and can repeat the command.

## T35: Tirion-built commits

- **The line of `autobuild.sh` counts as a co-author**, `Tirion` without an address. The commits that are
  already on `main` have no trailer, and their history is not rewritten.
- Only the start of a line in the body counts, so a commit that quotes the phrase within a sentence stays a
  person's. The subject does not count. Anyone can write the line: like a trailer, it is a trace, not a proof.
- GitHub's squash merges keep the line at the start of a line, also when the pull request had several commits.
- A trailer that names Tirion, in any case and with any address, is kept and no second entry is added.
- This repository gets 60 minutes and 30 mutants per commit. One mutation run of a central file takes about 6
  minutes, and the Fixer repeats it after each attempt. The defaults for other repositories stay.
- It is audited from a second clone, because a run writes reports into its checkout.

## T34: StrykerJS on slow suites

- **Only tests that import a mutated file run**, directly or through other files. Stryker runs its tests once
  on one worker before it mutates, and the whole suite of this repository did not fit into its 5 minutes.
- When no test is related, Stryker (with `allowEmpty`) ends without a report. Then it runs once more with all
  tests, in the time that is left, so the mutants in an untested file are still reported. A run that fails is
  not repeated.
- The limit of that first test run comes from the budget: its minutes, rounded up, and at least 5.
- **Some tests can be missed**: those that reach the code only through a child process or a lazy import may
  not count as related. If other tests are related, they do not run, and a mutant that only they would kill
  is reported as `survived` or `no-coverage`.
- The time for listing the mutants is not part of the budget's time, as before.

## T33: Audit from a given commit

- **`--since` replaces the starting point, not the queue.** It is the last commit that is not audited. A wrong
  one ends the run with exit code 1, also with `--hours`: waiting does not make it right.
- An interrupted batch is finished before `--since` is read, so a wrong commit is only reported after that.
- Commits are still queued one by one. After a kill in between, a run without `--since` continues after the
  last queued one. Only a kill before the first one needs the same command again.
- The next normal run starts at the commit that was queued last, which can now be an older one. It then sees
  newer commits again and skips those that were queued. `LedgerView.isQueued` is public for this.
- In the other direction there is a gap: with a `--since` newer than the last audit, the commits between the
  two are left out, as asked. An earlier `--since` adds them later.
- The revision is resolved at every poll. A SHA or a tag stays the same; a name that moves, such as
  `origin/main~3`, can skip commits. Tags are not fetched, so they must exist in the clone.
- Own merges are known from the ledger. With a new ledger, the merges of an older one are audited like others.

## T32: Existing tests are append-only

- **This closes the gap of T14** that a loosened assertion in an old test was not detected.
- The rules read lines, not syntax. They are strict on purpose: a good change that edits an old line is parked
  too. In particular, a new value in a one-line list changes that line, and a removed empty line counts.
- Added lines are judged without the old lines that reappear among them. A word such as `.skip` that was there
  before is no problem, and a comment around an old line is seen as one that is not closed.
- `/*` inside a string, such as `"src/**"`, is not a comment. The other words are also refused in strings
  and comments. `return` at the end of a line counts as a bare `return;`.
- The exception for imports is for `import` statements only. A `require` that gets more names is refused.
- Files in other formats, such as snapshots and JSON, only have the rule about removed lines.
- Not detected: new code in an old test that changes a value before it is checked, or an old block put inside
  a string. The second mutation run notices that when a mutant on the audited lines survives because of it.
- That comparison allows as many new survivors as there were `flakyKills` and `errors` in the first run. It
  cannot tell which mutants those were, since the ledger has only their number.
- The reason of a parked commit lists five problems at most, and the number of the others.

## T31: Evidence in the ledger

- `StepFailure` (T26) already had an optional `result`, and `recordStep` already passed it to the ledger.
  Only the Gatekeeper had to use it. There is no second error class.
- `askTirion` notes the session of every start, not only the one it returns: it throws when the provider keeps
  refusing, and the session would be lost. A session that is used again moves to the end of the list, because
  the last one is the one to resume.
- **A pull request that ends in an error is recorded too**, with the action `park` and what was known by then,
  such as checks that never finished. Its merge can still have happened when only the reply was lost: the
  merge effect decides, not this action.
- Checks of another commit than the pushed one are not recorded.
- A Fixer step that is parked as a whole, and a try that is repeated, keep no sessions: only a recorded fix
  has them.

## T30: The run log on main

- **This replaces the rule of T16** that the run log is only written to the checkout and committed by hand.
- **The price is one more commit, CI run and analysis per night.** The last line of the log is written after the
  report is committed, so the two cannot share a commit. There is no `[skip ci]`: the Analyst waits for an
  analysis of the newest commit on `main`, which would then never come.
- A run "audited a commit" when it recorded any step in the ledger. A run that only finished the Reporter step
  of a killed one therefore commits its log too.
- A failed commit of the log is one warning for all nights. Like the report, a rejected push counts as a
  connection problem, so it is tried for about five minutes first. The next run that commits a log tries again.
- After a kill, the log has no end. The next run commits it as it is, also when it starts in another night.
- A run of more than two nights commits the logs of the first and the last one only, as the ticket says.

## T29: Several report files in one commit

- **This replaces the rule of T15** that the HTML page is only written to the checkout. It is now in the same
  commit as the Markdown, and still written to the checkout.
- Only the Markdown decides whether a report is on `main` already, in the effect key and after a kill. A page
  that could not be made is therefore not added later, unless the Markdown of that night changes.
- A page that was made but cannot be written to the checkout is still committed. The problem is reported.
- `reportCommitter` throws when its first file is missing or not text.
- `isReportPath` takes the name of the run log from `runLogPath`, so the two cannot drift apart.
- Night Audit does not write to `.git/info/exclude` of the audited clone itself: the README asks the user to.
  The tests do the same in their clones, so their pulls show that git replaces the ignored page.
- The exclude line only helps while the page is untracked. After a pull it is tracked, and a second run in the
  same night changes it, so the next pull stops again. The README names `git restore` for that case.

## T28: The planned end after a kill

- **This replaces the rule of T16** that `--hours` counts from the new start after a kill. A start beat now
  has `until`, and a restart with the same `--hours` keeps it. The last start without an `end` beat decides.
- An end that has passed is kept until the next noon. To start new hours in the same night after such a kill,
  use `--fresh`, or run the command twice: the first run ends cleanly.
- The start beat also has `isEndKept`, which the ticket does not name. The run log needs it: the time of the
  beat is a little later than the time from which the end was counted, so the two cannot be compared.
- `schedule tick` passes `--fresh`. Its hours already lead to the end of the night. At the exact start they are
  the full hours, so a killed manual run with the same number would otherwise have set the end of the night.
- `run` now publishes whenever a finished commit is in no report, also when `main` could not be read. A report
  that could not be committed is thus tried again by the next run, even if that run audits nothing.
- When the heartbeat log cannot be read, the hours count from now and the run says so.

## T27: The retry command

- `nightaudit retry` only writes `retry` entries to the ledger. It needs no config and no secrets, and loads
  no Omega, so `main.ts` imports it directly; only `run` is loaded lazily.
- Exit codes: a SHA of fewer than 7 characters is a usage error (2), like giving both or neither of the SHA
  and `--machine`. A missing ledger is a refusal (1), also with `--machine`: it is probably the wrong folder.
  `--machine` without a match is not an error (0).
- **The Fixer makes only a parked fix again.** The others are taken unchanged from its last `done` entry, also
  those with state `none`. Their branch may be pushed already, and a branch is pushed once.
- The rule of T26 now holds in both directions: if the tests fail again while the SonarQube fix is kept from
  before, the tests are recorded as parked and the Fixer is not tried again.
- The Fixer gets a new budget after a retry: what the Mutator used, without what the Fixer used before. The
  report of the new night counts only the new use. When the Mutator alone used up the minutes, a retry helps
  only with a higher `budgets.minutesPerCommit`.
- A commit with one problem of its own and one of the machine has the cause `commit` (T26), so `--machine`
  does not take it.
- When the time of `--hours` is up, a retried commit counts as not begun until one of its steps starts again.
  Before, a finished Intake was enough, so it would have been started after the end.
- The rules for a stage whose previous stage is not done, and for the batch id `-r2`, came with T25.

## T26: Retry machine failures

- `recordStep` starts a step again after 1, 5 and 15 minutes when `classifyFailure` says that the machine
  failed and waiting can help. The fourth failure parks it. Every parked step now has a `cause`, and the
  `result` of a `StepFailure` if there is one.
- The retries are counted from the `retrying` entries in the ledger, since the last `retry` of the commit. A
  run that was killed during a wait starts the step right away; it does not wait for the rest.
- The end of `--hours` does not stop these waits. A commit that was begun is finished, and the waits of one
  step are 21 minutes at most. Only a plan limit leaves a step open (T25).
- A retry starts the whole step again, with a new budget. For the Gatekeeper this is safe: its effects are in
  the ledger, so a pull request that was merged before is checked again but not merged twice.
- A finished first fix is kept after **any** error in the second one, not only a `StepFailure` (T25). The second
  is then not tried again, even if that could help: the finished one should not wait or be made twice. The
  same holds for an accepted attempt in `killMutants`; the error goes into the note of the pull request.
- The Gatekeeper never retries because of a fix that the Fixer parked, since it cannot make that fix. A parked
  fix without a `cause`, as in older ledgers, counts as the commit's.
- CI that did not finish within 30 minutes, or never reported, used to count as "CI is not green". It is now a
  machine failure without a retry. A repository without CI ends there too.

## T25: Wait out plan limits

- `isProviderBusy` is now true only for a refusal. A lost connection keeps its own waits of 1, 5, 15 and 30
  minutes and still counts as Tirion runs; `classifyTirion` treats both as `machine`.
- `budgets.planWaitHours` counts from the first refusal of a job, also if Tirion worked in between. The last
  wait is shortened, so that the last try comes exactly at its end. The three short waits always happen.
- Reset times in the messages are not read: their format is not documented.
- A refused try is not a Tirion run, but the minutes it took count. When the commit's minutes are used up,
  there is no further wait, since Tirion would have no time to work.
- **A step can be left open**: `StepLeftOpen` ends it without an entry in the ledger when the time of the run
  is up. The end is checked before each wait, every minute of the 20-minute waits, and after each short one,
  so a run can end up to 15 minutes late. The next run starts the whole Fixer step again, also a first fix
  that was finished: the ledger has no place for half a step.
- A stage is skipped unless the stage before it is done. Otherwise the Gatekeeper would park a commit whose
  Fixer was left open.
- A batch whose first commit comes back after its Reporter finished gets the id `batch-<sha>-r2`, and so on.
- The cause `machine` is in the recorded fix only. The parked step gets it with T26.

## T24: Machine or commit failure

- `src/pipeline/failure.ts` sorts errors into `machine` and `commit`. Nothing uses the result yet (T25, T26).
  What is not recognised counts as `commit`, so that nothing is repeated forever.
- Where two rules of the ticket apply to the same error:
  - A rejected push is `commit`, whatever else its text says.
  - An installation that timed out or met a full disk is tried again, even if its output also has a text
    such as `ERESOLVE`: npm prints that as a warning too. A network text does not outweigh such a text,
    because package names can contain `network` or `connection`.
  - Several errors at once (`AggregateError`) are tried again only if every machine error among them allows it.
- A plain HTTP 403 of `gh` is not a sign-in error, because GitHub also answers rate limits with it.
- The texts for a full disk and the like count in any error, not only in those with a `code`: the StrykerJS
  adapter passes on only the text.

## T23: Ledger format for retries and evidence

- New in the format; nothing writes it yet:
  - A parked step can have a `cause` (`machine` or `commit`) and a `result`, which is what it found out
    before it failed.
  - The step state `retrying`, with a `reason`: the step failed and will be started again. An effect
    cannot have it.
  - The event `retry` with `sha` and `from`: a finished commit goes back into the queue, to its old
    place. Its steps from that stage onwards are forgotten; its effects stay, so none happens twice.
- **"Parking is final" (T06) now has an exception**: `retry`. `lastAuditedSha()` moves back with it.
- A commit belongs to the night of its last finish. The report of an earlier night, built again, still
  shows it as parked, because later entries are ignored there.
- `retry` refuses a stage after the parked one, which the ticket did not mention: the parked stage could
  never run again, so the commit would stay in the queue forever.
- Old ledgers load unchanged. **An older version cannot read a ledger with the new entries**: it reports
  `retrying` and `retry` as damage, and ignores `cause` and `result`.

## T22: mutmut test ids stay stable

- mutmut's pytest runs get
  `-o disable_test_id_escaping_and_forfeit_all_rights_to_community_support=true`. With `ids=str` and
  non-ASCII values, pytest escapes the ids again at every collection in the same process. mutmut collects
  several times in one process, so it did not find the tests it had selected, and every mutant ended with
  exit code 35 (`error`).
- **pytest does not support this option officially**, as its name says: it may cause problems or go away. It
  was tried with mutmut 3.10.0 and pytest 9.2.0, with both values of `process_isolation`. Only mutmut's
  copy of the repository gets it; `runTests` and the baseline do not.
- If every mutant of a commit still ends as an error, the commit is finished and not parked, but the log has
  a warning and the report says that nothing is known about its tests.

## T21: Tracing is off unless asked

- Omega reads `FI_API_KEY` and `FI_SECRET_KEY` from `process.env` by itself. Both runtimes now have
  `autoTracing: false`, and `run` builds its sink from the environment that the command was given
  (`src/trace.ts`). The drill gives its run an empty one, so it never sends a trace.
- `OMEGA_TRACE_FILE` and `OTEL_EXPORTER_OTLP_ENDPOINT` no longer have an effect.
- `DurableRunController`, which the schedule uses, also takes a sink from `process.env` when it has none,
  and has no `autoTracing` option. It gets one in memory. The ticket did not mention it.

## T17: Nightly schedule

- Recipe 41 calls the commands `omega durable-task due-run` and `omega worker`. That worker cannot run our
  code: tools from a spec file are stubs (stated under "Limits" in the recipe). `schedule tick` uses
  the same parts from `omega-core` in its own process instead: `runDueOmegaDurableTaskSchedules`
  and `DurableRunWorker`. The `omega` CLI is not needed.
- Omega queues agents only, and an agent needs a model. Ours is a fixed answer in code that calls one
  tool, which does what `run --hours` does. No model is asked.
- `lastRunAt` is not stored. Each tick derives it from the latest start time by the local clock, so
  the start follows daylight saving time, which Omega's daily cadence does not, and missed nights
  are not caught up one by one. The run store keeps a night from running twice.
- cron ticks every 15 minutes, as in the recipe, with one tick exactly at `--at`. `--hours` is at most
  24. After an interruption, the run gets only the hours that are left. If the night is already over, it
  finishes the commit in progress and publishes the report.
- A tick holds a lock while it works (`.nightaudit/schedule.lock`), so a run that Omega still has as
  running belongs to a dead process. A tick also leaves the night due while a run started by hand is active.
- `tick` is a public action, since cron has to call it.
- cron has a short `PATH` and no secrets. `PATH` is saved in `.nightaudit/schedule.json` at
  installation. Secrets are never copied: the entry loads `~/.nightaudit.env`, the file that
  `prepare.sh` already writes.
- If `crontab -l` fails for any reason other than "no crontab for", nothing is written. Taking it for an
  empty crontab would delete the user's other jobs.

## T19: End-to-end acceptance

- The ufo test uses the real services and checks what the ledger and `main` have afterwards. Started
  again, it checks the earlier result, because the fix can be replayed only once. In a later night, that
  adds a report without commits.
- `5cd9e67` has 5 mutants, not the 17 of `PLAN.md` and the ticket. The changed lines 331-334 have 5, and
  line 328 has 12. That line did not change; it is context in the diff. The survivor is the planned one.
- The py-sample test has real Python tools and a real Tirion. GitHub and SonarQube are the fakes of the
  drill, since the fixture is not a repository on GitHub.
- The live tests must not run in Tirion's shell sandbox. It refuses to rename files between directories
  (`EXDEV`), so `pip install -e` and `pnpm install` fail.
- A failed installation parks the commit, and parking is final, also when the cause was the machine and
  not the commit. There is no command to try a parked commit again. `docs/ACCEPTANCE.md` has the manual
  way that was used.

## T18: Forks and their SonarQube projects

- The project key is `<organization>_<repo>` as the ticket says. `init` derives it from the GitHub owner,
  whose case differs here, so the script corrects the key in the two generated files.
- The ufo fork is reset only while its `main` has nothing but upstream commits. A second run therefore
  never removes replayed commits or merged fixes.
- SonarQube has no gate status after the first analysis, so the script runs CI a second time.
- Upstream workflows on the forks stay on. Those that block merges on humanize are in `docs/FORKS.md`.

## T16: Run loop, heartbeat and the drill

- `run --hours` polls every five minutes. When the time is up, a commit that was begun is finished and
  the others stay in the queue, so a full queue cannot delay the morning report for hours.
- After a kill, `--hours` counts from the new start. The earlier end is not remembered. (Replaced by T28.)
- With `--hours`, reports are published once, at the end. When nothing was audited and `main` could
  not be read, or commits are left, nothing is published: "nothing merged" would not be true.
- The date in both log names is that of the night (noon to noon), as for reports. The log of a new night
  looks at the last beat of the one before, so a gap around noon is not lost.
- The heartbeat log also has a line for each start and end. A missing end is how a kill is recognised,
  so Ctrl-C counts as one too.
- Step times come from the ledger. The run log is rebuilt every minute, so it can be a minute old.
- A heartbeat that cannot be written does not stop the audit. It shows as a gap.
- The run log is written to the checkout only; T20 commits it by hand.
- The drill's fakes are in `src/drill/`, as a command cannot depend on `test/`. Its GitHub accepts a
  second pull request from one branch, which the real one refuses; otherwise the check proves little.
- The killed step does start twice. The drill checks that no *finished* step or effect is repeated.

## T15: Reports

- A night lasts from noon to noon in local time and has the date on which it starts, so a run over
  midnight has one report. A commit is in the report of the night in which its audit finished.
- Publishing is not a step of the Omega workflow: one night can have many workflows but has one
  report. `run` publishes when the queue is empty. T16 must decide when `--hours` publishes: the
  Slack message goes out once, so it should come at the end of the run.
- The report commit goes straight to `main`, as a pull request per night would wait for a person.
  With a protected `main` it fails; Slack then says so and `run` ends with exit code 1.
- The effect key is `night-<date>:reporter:report-<hash of the text>`. When more commits finish in the
  same night, the report is committed again; the same text is not.
- Intake skips commits that change only reports, recognised by their paths. Otherwise every report
  would be the next thing to audit.
- A Slack webhook cannot be asked what it posted. After a kill, a lost connection or a server error
  the message is not sent again: a missing one is better than two. Later runs in that night report
  this again with exit code 1. A refused message is tried again under a new key, `slack-<try>`.
- The HTML page is only written to the checkout: the ticket asks to commit only the Markdown file.
- The ledger has the number of pull requests with tests, not the number of tests, so the report
  shows pull requests and the mutants that they kill.
- Secrets are removed when the report is built, by value and by pattern. Long hexadecimal strings are
  cut to seven characters, since old SonarQube tokens look like a commit SHA. The ledger itself is
  not redacted; it stays in `.nightaudit/`.

## T14: The Omega workflow

- The ledger decides what is finished; the Omega checkpoint (`.nightaudit/workflow.json`) only says
  where to continue. Step results are in the ledger only, since every checkpoint repeats the output
  of all steps. A lost or unusable checkpoint is safe: a new workflow skips finished steps.
- Omega needs its steps in advance, so the queue is filled before the workflow is built. The Intake
  step then reads one commit. The Reporter is one step per workflow, `batch-<first sha>:reporter`.
  It only sums up; T15 writes the report.
- `run` repeats this until no commit is left. `--hours` is refused until T16 builds it.
- The first run starts with the newest commit of `main`. Merges that Night Audit made are not
  audited: their pull requests were checked.
- All stages of a commit work on the head of `main` at Intake (`base`), not on the commit itself.
  A fix must fit the current `main`, and SonarQube knows the lines of its latest analysis only.
  `git blame` finds the commit's lines there; lines that were replaced since are not audited. When
  `main` moves while the Analyst waits, the newer analysis can shift the lines of issues.
- Tests and SonarQube fixes get separate branches and pull requests. Together, `tests-only` could
  merge neither. `<stage>` in the branch and effect keys is the stage that found the problem:
  `nightaudit/<shortsha>-mutator` and `-analyst`, `<sha>:mutator:pr`, `:push`, `:merge`. Mutation
  runs on the local branch `-audit`.
- Checks on Tirion's work, in code: new tests may touch only test paths; a SonarQube fix may change
  only lines of the commit; no test that passed may be gone or skipped. Existing tests are
  append-only since T32. Surviving mutants are tested again; only tests that kill one are kept.
  That second mutation run does not count towards `mutantsPerCommit`.
- A suspected bug gets a pull request that is never merged, and the commit is parked. A parked
  step has no result in the ledger, so T15 must take the links from the `:pr` effects.
- The minutes budget counts work, not waiting for CI, SonarQube (30 minutes each at most) or a rate
  limit. What an interrupted step used is not counted.
- Tirion has no exit code for a 429, so its error text is matched. That pattern is a guess: we have
  not seen a real one. Night Audit waits 1, 5, 15 and 30 minutes and continues the same session.
- Omega asks for approval only when a model calls a tool, not for our fixed steps. The handler
  refuses everything, for agents that may be added. For Tirion, `fail-on-ask` does this.
- After a kill, Tirion can go on for a while in the old worktree. A restarted step therefore uses a
  new directory, `<name>.<attempt>`.
- `withRetry` and the fetch and push helpers moved out of `src/replay/`, since both use them.

## T13: Guardrails and merge policy

- `decideMerge` parks on red CI, a failed quality gate or an empty diff under every policy. A good
  pull request that the policy does not allow to merge is `leave-pr`. T14 must pass the result of
  `touchedPaths`, so that a rename out of the sources counts as a source change.
- `classifyNewTestFailure` compares with the baseline from before the diff instead of a list of new
  tests. When only tests changed, an old test that starts to fail was extended, so that is a
  `suspected-bug` too. A test file that does not load also is: the output in the report tells.
- Usage and attempt counts are plain data, so T14 can store them in the ledger and continue after a
  kill. Nothing here stops a running job: T14 must turn what remains into time limits.
- `nightaudit.yml` has no setting for Tirion runs per commit, so the limit is the constant
  `TIRION_RUNS_PER_COMMIT` (10). One `runTirion` call can start Tirion five times, so the last call
  can go over it. Model requests (`PLAN.md` section 5) are not in the ticket and are not tracked.
- A mutant that only unstable tests killed counts as neither killed nor survived (`flakyKills`).
  mutmut does not name the killing test, so in Python such kills stay in `killed`. They are also
  listed in `unattributed` when there are unstable tests, so the report can say so.
- Reports do not give the column of a mutant, so equal mutations on one line share their attempts.

## T12: Tirion bridge

- `runTirion` never throws for a failed job. It returns `done` or `parked` with a `reason`.
- Reaching `--max-model-requests` is not `budget_cap` in Tirion: it exits 1 with
  `exit_classification: incomplete` and `outcome.reason: step_limit` (seen in a real run). We park
  it as `budget_cap` too.
- `timeoutSec` and `maxModelRequests` apply to each attempt. There are at most five attempts, and
  `attempts` in the result is what the budget tracker (T13) must count.
- A resumed session gets the same prompt file again, because a run that stopped very early may not
  have seen it. The prompt builders therefore say to continue a job that was already started.
- Exit 0 without a readable result is parked as `invalid-output`, not treated as done.
- `tirion vortex status` runs once per `runTirion` call, not once per night, since it depends on the
  folder. When Vortex is not ready the job still runs; `vortexReady` tells the report.
- Besides the three Vortex variables in `PLAN.md`, Tirion has `TIRION_VORTEX_CLOUD` and
  `TIRION_VORTEX_SERVER_URL`. One of these two is required when the variables are used.
- Tirion gets its own credentials only, never the GitHub, SonarQube or Slack secrets.
- The rules in the prompts are only instructions. T13 and T14 must check the diff.
- Omega starts Tirion in its own process group, so it can outlive a `kill -9` of `nightaudit` until
  its own `--timeout`. T14 must not reuse a worktree that such a run may still be changing.
- Plan and rate limits (429) are not recognised here; T14 has the retry policy for them.

## T11: SonarQube client

- **The Free plan analyses only `main` and pull requests that target `main`.** Any other branch
  or pull request never gets an analysis, so `waitForAnalysis` runs into its timeout there.
- `api/issues/search` answers "0 issues" for a project or pull request that does not exist.
  `newIssues` therefore first checks that there is an analysis, and fails when there is none.
- The analysed commit comes from `api/project_analyses/search` for `main` and from
  `api/project_pull_requests/list` for a pull request. The task queue (`api/ce/activity`) needs
  administrator rights, so a failed analysis is only seen as a timeout.
- `waitForAnalysis` wants exactly the given commit. When several commits are pushed to `main` at
  once, CI analyses only the last one; T14 must wait for that one.
- SonarQube has no filter for the lines of a commit, so `newIssues` does it. The line numbers must
  be those of the latest analysis. For an older commit of `main`, T14 must first map its lines to
  the analysed commit (for example with `git blame`).
- An issue counts when any of its locations is on a touched line. A function that is too complex is
  reported at its name, which the commit may not have touched.
- Security hotspots are not issues and are not listed. The quality gate covers them.
- 429, server errors and lost connections are retried for about four minutes, or longer when
  `Retry-After` says so (at most five minutes per wait).
- `Clock` moved from `src/replay/` to `src/clock.ts`, since both use it now.

## T10: Python adapter

- **humanize:** mutmut 3.10.0 works on `python-humanize/humanize` (commit `14c3654`) with
  `process_isolation = "forkserver"`, so cosmic-ray is not needed. With the default `fork`, the clean
  run fails: `test_naturalsize` negates its parametrized argument in place (`test_args[0] *= -1`),
  and mutmut runs the tests for its statistics and the clean run in the same process, so the second
  run gets negative input. `spawn` fails the same way. No change to humanize was needed. The adapter
  tested the 74 mutants on lines 60-110 of `filesize.py` in about 30 s with 4 workers.
- mutmut runs in a temporary copy of the checkout. It reads its settings from `pyproject.toml` and
  writes `mutants/` next to it, so the generated `[tool.mutmut]` never touches the repository, not
  even after a kill. `.git` is not copied: tests that need it fail there. The repository's own
  `[tool.mutmut]` settings are replaced.
- Every other top-level entry is in `also_copy`. mutmut copies only the tests and a few known files,
  which leaves out `pytest.ini`, `tox.ini` and a `conftest.py` in the root.
- The ticket runs `<module>.x_<func>*`. That also matches `x_<func>2`, so the pattern is
  `<module>.x_<func>__mutmut_*`, and it is used when all mutants of the function are selected.
  Otherwise single mutants are named. A long function with one changed line would use up
  `mutantsPerCommit` with mutants on lines that did not change. Ranges and the budget work as for
  TypeScript (T09).
- To know the mutants before the run, `scripts/py_list_mutants.py` calls mutmut's internals: it has
  no command for that. The version is therefore pinned. Check that script when changing it.
- Results come from the JSON in mutmut's `.meta` files. They have no kind of mutation and no
  killing test: `mutator` is mutmut's name for the mutant, and `killedBy` is always empty. T13
  cannot use it to tell flaky kills in Python.
- `mutate` returns a `status`. `unsupported` has the `reason` and no mutants; the pipeline must park
  that commit. Running out of time is an error, as for TypeScript.
- Only the changed files are mutated. When no test runs any of them, mutmut stops with an error, so
  it runs again with all files mutated. If that works, the changed code has no tests
  (`no-coverage`). If not, mutmut cannot see what the tests run, and the result is `unsupported`.
- mutmut leaves some code alone: module level, nested classes, and functions with decorators other
  than `staticmethod` and `classmethod`. Changes there give no mutants.
- The environment is `.nightaudit/venv/` in the checkout, so a worktree needs its own `install`:
  the project is installed in editable mode. It has a `.gitignore` that keeps it out of commits.
- pytest results come from a small plugin, `scripts/nightaudit_pytest_report.py`, because Node
  cannot read JUnit XML without a dependency. Coverage is turned off with `--no-cov`.
- `isTestPath` accepts `test` and `tests` at the top level, and `test_*.py`, `*_test.py` and
  `conftest.py` anywhere.

## T09: TypeScript adapter

- `detect(repo)` returns an adapter for that checkout, which has the other methods. They take no
  repository argument, as in the ticket.
- StrykerJS is pinned to 10.1.1. The repository's own copy is used when it has the runner plugin
  and the same major version. Otherwise it is installed under `toolDir`, which the caller chooses
  and which is kept between runs. `typescript` goes with it: without it Stryker crashes on a
  repository that has a `tsconfig.json`.
- The line ranges are entries of `mutate` in the generated config, not `--mutate` arguments. They
  mean the same, but the argument is split at commas and the budget check reads the config.
- A range limits mutants to those completely inside it, so a mutant that starts above the changed
  lines is not made.
- Stryker's filter for related tests (`vitest.related`, `jest.enableFindRelatedTests`) is on since T34. It is
  off only in a second run, when no test is related, so that the mutants in an untested file are reported.
  They are `survived` rather than `no-coverage` when no test loads any of the mutated files: Stryker then has
  no coverage data.
- To apply the budget, Stryker first lists its mutants (`stryker serve stdio`, the `discover`
  request). Ranges are then cut at whole lines, earlier lines first. What is cut off is returned
  in `skipped` with the reason `budget`.
- Mutants carry `killedBy`, which the flaky-test accounting (T13) needs. Mutants turned off by a
  `Stryker disable` comment are left out. `baselineFlaky` also returns tests that always fail.
- Tests start through the runner's own script with Node, with its default config. Options in the
  repository's `test` script are not used, and Yarn Plug'n'Play is not supported.
- Installs, tests and Stryker run without the GitHub, SonarQube and Slack secrets.
- `isTestPath` accepts `test`, `tests` and `spec` only at the top level. Deeper, they can be
  shipped code, and such a change must not count as test-only.
- Package managers are looked up next to Node and in fixed directories, like git. Corepack is the
  fallback.

## T08: Replay mode

- `--from` is exclusive: replay starts with the commit after it, like `lastAuditedSha`. To feed
  `5cd9e67` first, pass `--from 5cd9e67~1`.
- Replay has its own ledger, `.nightaudit/replay.jsonl`, because the audit's ledger allows one
  writer and both run at the same time. A skipped commit is a parked step there.
- Commits go from a worktree straight to `origin/<mainBranch>`. The local `main` does not move, so
  Intake (T14) must fetch and read `origin/main`; it needs that for merged fix PRs anyway.
- The line added by `cherry-pick -x` is how `reconcile` finds a commit that was already pushed.
- `--count` counts applied commits per start. Skipped ones use up neither the count nor an interval.
- `--upstream` and `--from` are remembered, so `replay --count 18 --interval 20m` works alone.

## T07: Git and GitHub layer

- `gh pr checks` has no JSON output in the installed gh 2.45, so checks come from
  `gh pr view --json statusCheckRollup`. No checks at all is its own state (`none`), never
  "passed". Unknown outcomes count as failed.
- `squashMerge` needs the SHA the checks ran on (`--match-head-commit`), so a later push cannot
  slip in. It fails when GitHub only queued the merge.
- Comments are ledger effects too. A hidden marker with the effect key lets `reconcile` find them.
- Pull requests from forks are ignored when looking one up by branch: anyone can open one from a
  branch with the same name.
- Changed lines come from `git diff-tree -p -U0`, which gives the `git diff -U0` format without
  the user's display settings. A rename counts as touching both paths (`touchedPaths`), so moving
  a source file into a test directory is not a test-only diff.
- For a merge commit, the authors of the merged commits count as co-authors. Any `[bot]` account
  counts as an agent. "Claude" alone does not: it needs the agent's address or a model name.
- Worktrees accept only `nightaudit/<name>` branches, because an existing branch is reset to the
  base. The branch stays after the worktree is removed. Pushing it is left to the caller.

## T03: Omega checkpoints

- The cookbook imports `@omega/core`; the published package is `@future-agi/omega-core`.
- We save each workflow checkpoint to a file ourselves through the runner's `onCheckpoint`
  option (write, then rename) and continue with `AgentWorkflowRunner.resume`. Recipe 39
  does the same through `onEvent`.
- A step that was running when the process died runs again on resume, so every effect
  inside a step needs an idempotency key.

## T06: Ledger

- Entries are appended and fsynced. A last line that was cut short is dropped on the next
  open; damage anywhere else is an error, since a lost entry could repeat an effect.
- Node has no file lock API. The lock is an exclusive transaction on an empty `node:sqlite`
  database (`ledger.jsonl.lock`), which the OS releases on `kill -9`, so locks never go stale.
  Node 22 prints an `ExperimentalWarning` for it.
- One writer per ledger file. `readLedger` needs no lock, so `status` works during a run. A
  command that writes while a run is alive (replay, T08) needs its own ledger file.
- `once` takes `reconcile` as a required argument. It is also used after `fn` threw, because a
  timeout does not say whether the effect happened. If it cannot tell, it must throw.
- Additions to the ticket's API: `enqueue(shas)` fills the queue and `entries()` feeds reports.
- A commit is finished when its `gatekeeper` step is done or any of its steps is parked.
  Parking is final. `lastAuditedSha()` never moves past an unfinished commit.

## T05: Config and init

- `yaml` is a new runtime dependency: Node has no YAML parser. Validation is our own code.
- `repo`, `sonar.organization` and `sonar.projectKey` are required; everything else has the
  default shown in `PLAN.md` section 6, except `scope.mustNeverBreak`, which defaults to empty.
  Unknown keys are errors, so a typo cannot silently turn a setting off.
- Missing secrets load as undefined. The stage that needs one reports it.
- git runs by absolute path from a fixed list of system directories (`src/git/executable.ts`),
  not through `PATH` (SonarQube rule S4036). A git installed elsewhere is an error.
- `nightaudit init` writes its workflow to `.github/workflows/nightaudit.yml`. It skips that
  file when another workflow already runs a SonarQube scan.
- The SonarQube project key defaults to `<owner>_<repo>` with the owner's GitHub casing, as in
  `PLAN.md`. Keys are case-sensitive, so a project created under another key (T18 names
  `<organization>_<repo>`) needs `sonar-project.properties` written first or edited after.
