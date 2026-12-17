# Night Audit — build plan

Entry for WeMakeDevs **Night Shift** (Dec 17–23, 2026, IST). Solo build.
Hard deadline: **Wed Dec 23, 11:59 PM IST**.

## 1. What it is

A CLI (`nightaudit`) you run in a repo with one config file. Each night it takes
the commits merged to `main` since the last run and audits every one with checks
that are too slow for a pull request:

1. SonarQube new-code issues for the commit.
2. Mutation testing on the changed lines only.

Tirion repairs what fails (tests that kill surviving mutants, fixes for Sonar
issues). Nothing merges unless the SonarQube quality gate passes. In the morning
there is a report.

One-line pitch: **"Your agents ship all day. This checks their work all night."**

## 2. Qualification checklist (miss one and the entry is not judged)

- [ ] Public GitHub repo, started during the hackathon, README explains the agents and how to run them.
- [ ] Built with Tirion as the main tool; every other AI tool listed in the README.
- [ ] Agents run on Omega.
- [ ] SonarQube Cloud project link, quality gate passing on `main` of **this** repo.
- [ ] Run log: agents worked unattended for at least 6 hours. Answering an agent's question counts as touching it.
- [ ] Demo video, 3 minutes or less: Tirion building with SonarQube checks, the agents working, the pull-the-plug test.
- [ ] Submitted on the WeMakeDevs project page before the deadline.

Judging: Tirion + SonarQube 25, Omega 25, how well they work together 20,
would a real team leave it running 20, demo video 10. Best Morning Report is a
separate prize.

## 3. Facts confirmed by research (Dec 17)

| Topic | Fact | Consequence |
|---|---|---|
| Omega platforms | macOS and Linux only; Windows partial | Run in WSL2. README documents WSL2 as the Windows path. |
| Omega install | `npm i -g @future-agi/omega` (1.4.2), Node >= 22.18 | `omega doctor` to verify |
| Omega durability | A new worker on the same store continues after the last saved tool turn. Workflows checkpoint per step. Side effects in the in-flight turn can repeat. | Use a checkpointed workflow (cookbook recipe 39). Idempotency keys on every external effect. |
| Omega + CLI agents | `omega subagent run --command <cli> --task "..."`; cookbook recipe 52 (`CommandSubagentRunner`, `SubagentSupervisor`) | This is the Tirion bridge |
| Omega schedule | Cookbook recipe 41: cron + `omega durable-task due-run` + `omega worker` | Nightly trigger |
| Tirion headless | `tirion --prompt`, `--format result-json`, `--timeout`, `--cd`, `--resume`, `--mode build`, `--prompt-permission-mode fail-on-ask` | Fixer runs unattended and never waits for a human |
| Tirion exit codes | 0 ok, 1 incomplete/failed, 2 bad args, 3 unknown session, 75 provider connection lost (safe to retry), 143 timeout | Map to retry / park |
| Tirion + SonarQube | Native checks need Sonar Vortex on the SonarQube organisation (not on the Free plan). Headless env vars: `TIRION_VORTEX_TOKEN`, `TIRION_VORTEX_PROJECT`, `TIRION_VORTEX_ORGANIZATION`; `tirion vortex status` exits 1 when not ready. | Use Vortex if the hackathon grants it; otherwise the hosted SonarQube MCP server (included on Free) |
| SonarQube Cloud Free | Analyses `main` and PRs that target `main`. No other branches. No custom quality gates. Coverage needs CI-based analysis (automatic analysis off). | Every fix is a PR against `main`. Scanner runs in GitHub Actions. Default gate. |
| StrykerJS | `--mutate "src/file.ts:10-20"` line ranges; JSON reporter. Under pnpm the Vitest plugin must be listed in `plugins`. | Diff-scoped mutation works. Always set `plugins`. |
| mutmut 3 | Filters by mutant name pattern (`pkg.mod.x_func*`), config key `source_paths`, POSIX fork | Map changed lines to functions. Needs per-repo tuning. |
| Fork test: unjs/ufo | 489 tests in 2 s. Latest fix `5cd9e67` (`src/utils.ts` ~331–334): 17 mutants, 16 killed, **1 survivor** (Regex mutant on line 333) in 6 s. Only 5 of the 17 are on changed lines, see `docs/ACCEPTANCE.md` | TypeScript demo target and first end-to-end case |
| Fork test: humanize | 762 tests pass in 5.5 s; mutmut clean run failed in its mutated copy on first try | Python adapter has a spike; fallback cosmic-ray or another repo |

Still unconfirmed, tested in tickets T03/T04: live kill-and-resume of an Omega
run; the Claude plan working in headless Tirion; Vortex access for participants.

## 4. Architecture

```
nightaudit run
  └─ Omega checkpointed workflow (one step = one commit x one stage)
       1 Intake      list commits on main since last audited SHA -> queue
       2 Analyst     SonarQube new-code issues for the commit
       3 Mutator     adapter runs mutation on changed lines -> survivors
       4 Fixer       Tirion (headless, via Omega subagent runner) on a fix branch
       5 Gatekeeper  open PR -> wait for CI + quality gate -> apply merge policy
       6 Reporter    Markdown + Slack + HTML page
```

- **Language adapters** behind one interface: `detect()`, `runTests()`,
  `baselineFlaky()`, `mutate(changedRanges)`, `isTestPath(path)`.
  TypeScript/JavaScript: Vitest or Jest + StrykerJS. Python: pytest + mutmut.
- **Ledger** (`.nightaudit/ledger.jsonl`, append-only, atomic writes). Step key
  `sha:stage`. Effect key `sha:stage:effect` for PR creation, merge, Slack post,
  report commit. An effect with a recorded key is never performed twice.
- **Worktrees**: each fix runs in its own git worktree so a kill never leaves
  `main` dirty.
- **No human in the loop**: Tirion runs with `fail-on-ask`; Omega approval
  policy auto-refuses. Anything refused or uncertain is **parked** with a reason
  and appears in the report.

## 5. Guardrails

1. Merge policy from config: `tests-only` (default), `none`, `all`.
2. Under `tests-only`, a diff touching any non-test path can never auto-merge.
   Enforced by checking the diff paths in code, not by prompt.
3. A new test that fails on current code is never edited to pass. It is parked
   as a **suspected bug** with the failing output.
4. Nothing merges without CI green and the SonarQube quality gate passed.
5. Budgets per commit: wall time, mutants, Tirion runs, model requests.
6. Flaky baseline: run the suite twice before mutation; unstable tests are
   excluded and reported.
7. Mutants that survive `maxAttemptsPerMutant` Tirion attempts are reported as
   "unkilled, skipped" (likely equivalent).
8. Rate limits and lost connections back off and retry; they never prompt.

## 6. CLI and config

```
nightaudit init                 write nightaudit.yml, sonar-project.properties, CI workflow
nightaudit run [--hours N]      audit the queue; resumes automatically after a kill
nightaudit status               queue, parked items, last heartbeat
nightaudit report [--date D]    rebuild report outputs
nightaudit replay --count N --interval 20m   feed upstream commits onto main (demo "day shift")
nightaudit drill                pull-the-plug drill: kill mid-step, restart, assert no duplicates
```

```yaml
# nightaudit.yml
repo: Ishaan2053/ufo
mainBranch: main
language: auto            # auto | typescript | python
merge: tests-only         # tests-only | none | all
scope:
  include: ["src/**"]
  mustNeverBreak: ["auth", "money math", "permissions"]   # hint for the fixer
sonar:
  organization: ishaan2053
  projectKey: Ishaan2053_ufo
budgets:
  minutesPerCommit: 25
  mutantsPerCommit: 80
  maxAttemptsPerMutant: 2
  mutationWorkers: 2      # 16 GB laptop
report:
  markdownDir: reports
  slackWebhookEnv: NIGHTAUDIT_SLACK_WEBHOOK
  html: true
```

Secrets come from the environment only: `GITHUB_TOKEN`, `SONAR_TOKEN`,
`NIGHTAUDIT_SLACK_WEBHOOK`, model credentials. Never written to the repo.

## 7. Morning report

- `reports/YYYY-MM-DD.md` committed to the repo (also the human-readable run log).
- Slack message: five lines and a link.
- `reports/YYYY-MM-DD.html`: single static page built for a screenshot card.

Content: commits audited (agent-written vs human, from co-author trailers);
mutants generated, killed, survived; tests added and merged; Sonar issues found
and fixed; PRs waiting; **suspected bugs**; parked items with reasons; budget
used. Quiet day: "Nothing merged. Nothing to audit."

## 8. Supported in version 1

| | Supported | Not yet |
|---|---|---|
| Languages | TypeScript, JavaScript, Python 3.10+ | everything else |
| Test runners | Vitest, Jest, pytest | Mocha, unittest-only |
| Repos | single-package GitHub repos, suite under ~3 minutes | monorepos, GitLab, Bitbucket |
| Environments | Linux, macOS, Windows through WSL2 | native Windows |

## 9. Risks and fallbacks

| Risk | Fallback |
|---|---|
| Omega resume behaves differently than documented | Own ledger already makes every step restartable; wrap each stage as a separate durable run |
| Claude plan not usable in headless Tirion | Provider API key, or a local model through Ollama |
| No Vortex access | Tirion uses the hosted SonarQube MCP server; the audit runs the scanner in CI |
| mutmut unstable on the Python fork | cosmic-ray, or a different Python fork; Python stays a supported adapter proven on a fixture repo |
| Free-tier rate limits during the 6-hour run | Backoff, budgets, replay interval of 20+ minutes |
| Laptop sleeps mid-run | Disable sleep, WSL keep-alive, heartbeat log shows gaps honestly |

## 10. Schedule

| Day | Goal | Tickets |
|---|---|---|
| Thu 17 | Machine, accounts, scaffold, gate green, spikes written | T00–T03 |
| Fri 18 | Spikes run; config, ledger, git layer, replay | T04–T08 |
| Sat 19 | Both adapters, Sonar client, Tirion bridge | T09–T12 |
| Sun 20 | Guardrails, Omega workflow, reports; **first overnight run** | T13–T16 |
| Mon 21 | Fix what the run exposed, schedule, forks; **official 6-hour run** | T17–T18 |
| Tue 22 | End-to-end acceptance, README, gate green; spare overnight run | T19 |
| Wed 23 | Video, submit by evening, buffer | T20 |

## 11. Demo video outline (3 minutes)

1. 0:00 Problem in one sentence; the pitch line.
2. 0:20 Tirion building a ticket headless with SonarQube checks; PR with gate.
3. 0:55 `nightaudit run` on the ufo fork: commit `5cd9e67`, 5 mutants on the changed lines, the survivor on line 333, Tirion writes the test that kills it, gate passes, tests-only merge.
4. 1:50 Pull the plug: kill mid-step, restart, it resumes; ledger shows no duplicate PR.
5. 2:20 Morning report: Markdown, Slack, the card. A parked suspected bug.
6. 2:45 Six-hour log heartbeat and the SonarQube project page.

## 12. Second phase (from Dec 17, evening)

T00–T19 built the product above. The second phase is planned in
`docs/ROADMAP.md` and ticketed as T21–T78. Where it differs from the sections
above, the ticket is right. The rules that hold for all of these tickets:

1. **Fixed code decides, agents advise.** New Omega agents (Analyst brief, mutant
   triage, reviewer) run on a Claude plan. They change order, text and one extra
   round of work. They never relax the merge policy, CI, the quality gate or a
   check on Tirion's work, and the reviewer never blocks a merge.
2. **Every agent has a fallback.** No model, a plan limit or a bad answer means
   the fixed rules of the first phase, and the report says so.
3. **Off by default** in code: agents (`agents.model: none`) and fuzzing. Drill,
   demo and unit tests never call a model or a live service.
4. **Machine failures are retried, commit failures are parked.** Plan limits are
   waited out.
5. **The ledger stays the source of truth**, also for the report. The steps of
   the Omega workflow do not change.
6. Official run on Monday Dec 21: the ufo fork, all commits that are left to
   replay. humanize and this repository get runs of their own.
