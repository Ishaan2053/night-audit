# Acceptance

End-to-end checks of Night Audit. They use real services, so they run only with `NIGHTAUDIT_LIVE=1`;
`pnpm check` skips them.

| | Check | Result on 2026-12-17 |
|---|---|---|
| (a) | ufo fork: replay `5cd9e67`, audit, merge | **Pass** on the second try, with 5 mutants instead of 17. See below |
| (b) | py-sample through the Python adapter | **Pass** outside Tirion's shell sandbox |
| (c) | The pull-the-plug drill | **Pass** |
| (d) | `nightaudit demo`: 2 commits, 1 merged, 1 suspected bug | **Pass** on 2026-12-21, run as a stranger would: `npx github:Ishaan2053/night-audit demo` in an empty folder with an empty cache took 54 s (the 130 MB download included), the second run 26 s. Same result both times |
| | `init` and a short `run` on this repository | **Works**, but the commit had nothing to mutate |
| (e) | Official run on ufo, 8 hours, 2026-12-21 | **Pass**: 8 h 0 min, no restart, no gap; 53 commits replayed, 5 pull requests merged. See [Official run](#official-run-t20) |

Run the commands in the root of this repository, from a normal terminal. Inside Tirion's shell sandbox,
`pnpm install` and `pip install -e` fail with `EXDEV` (invalid cross-device link). Keep the order of the
arguments: with `--disable-console-intercept` before the file, Vitest takes the file as the value of that
option and runs **every** live test.

## (a) The ufo fork

Needs the clone from `scripts/setup-forks.sh` in `~/code/forks/ufo` (or its path in `NIGHTAUDIT_UFO_DIR`),
`GITHUB_TOKEN`, `SONAR_TOKEN`, and `gh` and `tirion` signed in. It pushes to the fork, opens and merges a
pull request, and posts to Slack when `NIGHTAUDIT_SLACK_WEBHOOK` is set.

```sh
NIGHTAUDIT_LIVE=1 pnpm exec vitest run test/e2e/ufo.live.test.ts --disable-console-intercept
```

The same by hand:

```sh
cd ~/code/forks/ufo
node ~/code/night-audit/src/cli/index.ts replay --upstream upstream/main \
  --from a7b94e69ff6159de8ddfd4940c90db4708c0d67e --once
node ~/code/night-audit/src/cli/index.ts run
node ~/code/night-audit/src/cli/index.ts status
```

| Expected | Seen |
|---|---|
| The fix is replayed | [`fa3d659`](https://github.com/Ishaan2053/ufo/commit/fa3d6590b0caee3558c56971fcfaf14eda380b15) |
| About 17 mutants | **5**: 4 killed, 1 survived |
| One survivor near `src/utils.ts:333` | `Regex` on line 333: `/^\/+/` became `/\/+/` |
| A test pull request written by Tirion | [#1](https://github.com/Ishaan2053/ufo/pull/1), 1 Tirion run; it adds `test/utils.test.ts` only |
| Gate passed | CI and the SonarQube quality gate passed |
| Merge under `tests-only` | `d28db61`, "CI and the quality gate passed, and only tests changed" |
| Report | [reports/2026-12-17.md](https://github.com/Ishaan2053/ufo/blob/main/reports/2026-12-17.md), and a Slack message |

**Why 5 and not 17.** The commit changed lines 331-334, and these have 5 mutants. Line 328 has 12 more,
which makes 17, but it did not change: it is context in the diff. This was checked by mutating both ranges
with the same adapter. The test now expects 5.

**What went wrong first.** The first run was started inside the sandbox. `pnpm install` failed, and the
commit was parked, as [that report](https://github.com/Ishaan2053/ufo/blob/main/reports/2026-12-16.md)
says. Parking is final and the fix can be replayed only once, so the one `parked` line was removed from
`.nightaudit/ledger.jsonl` by hand. The original is next to it, in `ledger.before-retry.jsonl`. The next
run continued at the Mutator. That is why the run log calls the step "interrupted"; nothing was killed.
The test still failed at the end of that run, on its check for about 17 mutants. With the corrected number
it passed on the finished result.

**Started again**, it passed with "nothing merged, nothing to audit": no second pull request, merge or
report. In a later night it would add a report without commits.

### After the acceptance run

`5cd9e67` is used up on the fork. To record it live for the video, `main` has to go back. This has not been
tried, and it removes the merged test and both reports from `main`:

```sh
cd ~/code/forks/ufo
git fetch origin
git push --force-with-lease=main:"$(git rev-parse origin/main)" origin f6990bc8c24f8980e90f521dbeeb8cf9b19f997b:refs/heads/main
mv .nightaudit .nightaudit-acceptance
```

## (b) py-sample

Needs `python3` with `venv`, access to PyPI, and `tirion` signed in. The Python tools (pytest, mutmut), git,
Omega, the ledger and Tirion are real. GitHub and SonarQube are fakes.

```sh
NIGHTAUDIT_LIVE=1 pnpm exec vitest run test/e2e/python.live.test.ts --disable-console-intercept
```

Expected and seen: two mutants survive on line 8 of `src/py_sample/__init__.py`, because no test uses
exactly 50. Tirion's tests kill both, only files under `tests/` change, and the pull request is merged on
the fake GitHub. It took 111 s. Inside the sandbox it failed at `pip install -e`.

### The Python adapter alone

Needs `python3` with `venv` and access to PyPI, but no account. It also checks that mutants are tested when
the test ids are not ASCII (`ids=str`), which ended in `error` for every mutant before T22.

```sh
NIGHTAUDIT_LIVE=1 pnpm exec vitest run test/adapters/python.live.test.ts --disable-console-intercept
```

Expected: both tests pass. The test with non-ASCII ids was added in T22 and has not been run yet.

## (c) The drill

Needs no account. Git, Omega, the ledger and the `kill -9` are real; the rest are fakes.

```sh
scripts/pull-the-plug.sh
# the same as a test:
NIGHTAUDIT_LIVE=1 pnpm exec vitest run test/e2e/drill.live.test.ts --disable-console-intercept
```

Seen in 26 s:

```
PASS  Killed during the Fixer stage        70d3737 fixer was started
PASS  The restarted run finished the work  exit code 0, the step is done, 0 commits left
PASS  No finished step ran twice           3 steps finished before the kill, none ran again; 3 steps ran after it
PASS  No external effect happened twice    4 effects, each done once
PASS  No duplicate pull request            1 on GitHub, 1 in the ledger

Drill: PASS
```

The drill with `--repo`, on a real repository, has not been run.

## An agent on a Claude plan

Needs `claude`, signed in to a Claude plan. It asks one question through Omega and uses a little of the plan. No
API key is passed on, and nothing else is contacted.

```sh
NIGHTAUDIT_LIVE=1 pnpm exec vitest run test/e2e/claude.live.test.ts --disable-console-intercept
```

Expected: the answer is 42 with `source: "model"`, and the calls and tokens are printed. If it fails, the printed
`reason` says why. Added in T37; passed on 2026-12-18, see the first rehearsal below.

## This repository

```sh
node src/cli/index.ts init
node src/cli/index.ts run
```

- `init` found TypeScript with Vitest and wrote `nightaudit.yml`. It kept `sonar-project.properties`, and
  skipped the workflow because `ci.yml` already runs a SonarQube scan.
- `run` took 7 s and ended with exit code 0. A first run audits the newest commit only. That was `68e3648`
  (T18), which changed no file under `src/`: **0 mutants, no fix, nothing parked**. So this shows that the
  setup, the report and Slack work here, not that the audit finds something.
- The report was committed to `main` as `8978a12`:
  [reports/2026-12-16.md](https://github.com/Ishaan2053/night-audit/blob/main/reports/2026-12-16.md). It has
  the date of the night before because it was before noon.

## First rehearsal (T55)

Run on 2026-12-18 by the operator, from a second clone at `be87f1d` (T21-T54 merged, none parked), while
`autobuild.sh` was stopped.

| Check | Result |
|---|---|
| Future AGI keys | **Skipped**: the keys do not exist yet. No trace and no screenshot |
| SonarQube MCP spike | **PASS**: 14 tools, see [SPIKES.md](SPIKES.md) |
| One agent call (`test/e2e/claude.live.test.ts`) | **PASS**: `source: "model"`, 1 call, 1226 tokens |
| Resumed Tirion session in another folder | **FAIL**, see below |
| `test/adapters/python.live.test.ts` | **PASS**: 2 tests in 43 s |
| `test/adapters/typescript.live.test.ts` | **PASS**: 1 test in 70 s |
| Fork reset, dry run and real | **PASS**: exit code 0, see [FORKS.md](FORKS.md) |
| CI and quality gate of both new `main`s | **PASS**: `Night Audit CI` green, analysis of that SHA, gate OK |
| `doctor --probe` in the ufo fork | **PASS**: no FAIL, no WARN; the Claude plan was probed |
| `replay --plan` in the ufo fork | 53 commits left, 15 with code in scope, none skipped |

**Resumed Tirion session: FAIL.** `--resume <id>` with `--folder-gone here --force-cross-workspace` ends
with exit code 3 and "no sessions named ...", both from an unrelated folder and from a second worktree
of the same repository. In the same folder the session resumes and answers "cedar". Sessions belong to
one workspace, so after a lost worktree the Fixer starts a fresh session (the fallback of T45). No
fix ticket: the fallback covers it.

### Two hours on ufo

```sh
cd ~/code/forks/ufo
nightaudit run --hours 2
nightaudit replay --upstream upstream/main --from f2857c73037af061718a777f521533432ac52504 --count 30 --interval 4m
```

The interval was 4 minutes, not 8, and the count 30, not 10, to reach upstream fixes within two hours.
The run was killed with `kill -9` twice and started again with the same command: once at 02:46 UTC
just after a Fixer step had finished, and once at 04:45 UTC while Tirion worked in the Fixer step of
`376198a`.

- **Kill and restart:** both restarts printed `the run before was killed, so its planned end is kept:
  04:45`. The second one printed `continuing the interrupted run`, ran the Fixer of `376198a` again and
  finished it. The run ended by itself at 04:49 UTC with exit code 0.
- **Effects:** report, Slack message and run log are in the ledger once each, started and done. No pull
  request was opened, so this run does not show that a pull request is never made twice (the drill
  above does).
- **Report:** [reports/2026-12-17.md](https://github.com/Ishaan2053/ufo/blob/main/reports/2026-12-17.md),
  run log [reports/runlog-2026-12-17.md](https://github.com/Ishaan2053/ufo/blob/main/reports/runlog-2026-12-17.md).
  It opens with the headline "Nothing needs you, but 1 change would go unnoticed by the tests." The
  night is the 17th because a night runs from noon to noon.
- **Slack:** posted.
- **Numbers:** 31 commits audited (30 replayed plus the setup commit; 16 by bots, 15 by people), 18
  mutants, 17 killed, 1 survived (`src/parse.ts:205` in `376198a`; Tirion tried and it is likely
  equivalent), no new test, 0 SonarQube issues, 0 suspected bugs, 0 pull requests, 0 parked.
- **Agents:** 8 agent runs, 16 model calls, 59k tokens; none fell back to fixed rules.
- **Time:** 0.4 minutes per commit on average, since most were dependency and docs changes; the longest
  was `376198a` with 7.2 minutes, the kill included. The queue was empty after every commit, so even 4
  minutes between commits kept up.
- **Plan limits:** none hit.
- **Parked:** nothing.

This rehearsal had few fixes to find: upstream ufo in this range is mostly dependency updates. The longer
rehearsal of T20 goes further into the history.

## Official run (T20)

Run on the night of Monday 2026-12-21, 00:54 to 08:54 IST, from the second clone at `c07b7bf` (T98 merged,
none parked), with `autobuild.sh` stopped and nothing else running. The ufo fork was reset first
(`scripts/reset-forks.sh --yes --only ufo`); `doctor --probe --hours 8` had no FAIL, only the WSL sleep warning.

```sh
cd ~/code/forks/ufo
nightaudit run --hours 8
nightaudit replay --upstream upstream/main --from f2857c73037af061718a777f521533432ac52504 --count 53 --interval 7m
```

- **Run log:** [runs/runlog-2026-12-20.md](../runs/runlog-2026-12-20.md), an unchanged copy of the one in `reports/` (also
  [on the fork](https://github.com/Ishaan2053/ufo/blob/main/reports/runlog-2026-12-20.md)). Ran for 8 h 0 min,
  0 restarts after an interruption, 0 gaps longer than 3 minutes, 508 heartbeats. Windows was kept awake.
  Nobody touched the machine.
- **Report:** [reports/2026-12-20.md](../reports/2026-12-20.md), with the [HTML page](../reports/2026-12-20.html)
  and the [card](../reports/2026-12-20.png). Headline: "Nothing needs you. 54 commits audited, 5 fixes merged,
  14 test gaps closed." The night is the 20th because a night runs from noon to noon.
  The report files were rebuilt on Dec 21 with `nightaudit report --date 2026-12-20` after T103 redrew the
  card, and again on Dec 23 after T119 (now "5 test pull requests merged", with a **What went wrong** section); the
  numbers come from the same ledger and did not change, and the footer says `(rebuilt)`.
- **Numbers:** 54 commits audited (53 replayed plus the setup commit; 31 by people, 23 by bots). 76 mutants:
  61 killed, 15 survived. 5 pull requests of new tests, all merged after CI, the quality gate and the second
  agent's review, killing 14 surviving mutants. 0 SonarQube issues on new code, 0 suspected bugs, 0 parked.
- **The highlighted fix:** upstream `5cd9e67` (`fix(withoutBase): collapse leading slashes`), replayed as
  `03affa9`, left a surviving mutant at `src/utils.ts:333`; Tirion's tests killed it in
  [ufo#6](https://github.com/Ishaan2053/ufo/pull/6), merged.
- **Left:** one mutant at `src/parse.ts:205` in `4a28bd0`; Tirion tried twice and could not kill it.
- **Agents:** 23 Omega agent runs, 37 model calls, 154k tokens; none fell back to fixed rules.
- **Time:** 17 minutes of work and 7 Tirion runs in all. The replay fed all 53 commits by 06:40 IST, and
  the last step ended at 06:43.
- **Effects:** 5 pull requests, 5 merges, 1 report, 1 run log, 1 Slack message, each once in the ledger.
- **Memory:** at least 4.2 GB free the whole night (WSL, 6.8 GB, no swap).

The pathe run of the night before (2026-12-20, 8 h 4 min, no restart) did not reach its SonarQube commits:
its replay started one commit too late, upstream's own tests failed from `1492827` on, and SonarQube stopped
analysing `main`. See [ROADMAP.md](ROADMAP.md). Its eval results are in [EVALS.md](EVALS.md).

## After T99–T105: one hour on pathe

Run on 2026-12-21, 15:40 to 16:40 IST, from the second clone at `681fb74`, on the pathe fork after
`scripts/reset-forks.sh --yes --only pathe` and `merge: all`: `run --hours 1` and
`replay --upstream upstream/main --from c885fe6 --count 8 --interval 3m`. A check of the fixes, not a qualifying run.

- **Coverage (T99):** 4 calls of the Analyst's `sonar_coverage` tool, 4 answered, none refused (the official run
  had every call refused). Briefs now name covered and uncovered lines, for example `690a8ad`: "line 32 of
  src/path.ts has a branch with 0 of 1 conditions covered".
- **Result:** 8 commits replayed, 3 test pull requests merged
  ([pathe#7](https://github.com/Ishaan2053/pathe/pull/7), [#8](https://github.com/Ishaan2053/pathe/pull/8),
  [#9](https://github.com/Ishaan2053/pathe/pull/9)), 0 parked, 0 restarts, at least 3.5 GB free.
- **Report:** [on the fork](https://github.com/Ishaan2053/pathe/blob/main/reports/2026-12-21.md), with the card of
  T103 and T105; Slack posted.
- **Card of the official run:** the files in `reports/` were rebuilt once more after T105.

## SonarQube scene on pathe: a fixed issue and a `kill -9`

Two runs of 2 hours on 2026-12-22 (IST), `merge: all`, with the last 5 upstream commits replayed 4 minutes apart.
[FORKS.md](FORKS.md) says why only 5. A script started, killed and restarted the runs. Neither is a qualifying run.

**First run, 02:33 to 04:33, at `16d0d08`: no SonarQube fix.** SonarQube raised 6 issues of `typescript:S8786` (regular
expressions with super-linear runtime) and the analyst got all 6, with the coverage read by code (T106). Tirion wrote
both fixes, but one was dropped because a type check that failed before the change still failed, and the other was
refused because it added tests. Two test pull requests merged (pathe#10, #11). T107 and T108 came out of this run.

**Second run, 13:23 to 15:23, at `267a0f7`, after a reset of the fork:**

- **Fixed:** `97bbc05` (upstream `1492827`) had 2 issues in `src/_path.ts`. Tirion replaced the slow expression in both
  places in [pathe#13](https://github.com/Ishaan2053/pathe/pull/13). Tests, CI, the quality gate and the second agent's
  review passed, and it merged at 13:49. SonarQube closed both issues as fixed at 13:49:48.
- **`kill -9`** at 13:41, while Tirion worked on that fix. The script started the run again 20 s later. It stopped 6 leftover
  processes, the old Tirion among them (T108), and continued the same commit. Each pull request was opened once.
- **T107 live:** Tirion's own check failed again, Night Audit's checks passed, and the log says so.
- **Also merged:** new tests in [pathe#12](https://github.com/Ishaan2053/pathe/pull/12) and
  [#15](https://github.com/Ishaan2053/pathe/pull/15).
- **Not fixed:** the 4 issues in `src/_glob.ts` of `7960bd8` (upstream `55a21be`). The commit was parked: two of upstream's own
  tests, "exploits" and "fuzz_tests", failed on this machine.
- **False alarm:** [pathe#14](https://github.com/Ishaan2053/pathe/pull/14) and the report call those two tests a suspected bug
  and new. They are neither. They need 6 to 15 s here and vitest stops them after 5 s, also on the idle machine
  afterwards; in GitHub's CI they pass.
- **Report and run log:** [report](https://github.com/Ishaan2053/pathe/blob/main/reports/2026-12-22.md),
  [run log](https://github.com/Ishaan2053/pathe/blob/main/reports/runlog-2026-12-22.md): 1 restart, no gap over 3 minutes. At least
  2.9 GB of memory was free.

## After the last ticket

On 2026-12-23 at `5e92a62` (T119 and T117 merged, nothing parked), in the second clone: `scripts/pull-the-plug.sh` ended with
`Drill: PASS` in 23 s, and then `nightaudit drill --hostile` with `Drill: PASS` in 14 s, all 10 rows.

## Open points

- A test that times out on a slow machine can be reported as a suspected bug, also when the test is not new (pathe#14).
  Since T110, only a test in a file that the new tests added or changed can be, and only when it fails twice. Unit tests
  cover this; no live run has shown it yet.
- The report can say "0 fixed and confirmed closed" for issues that are closed: it asked SonarQube 44 s before the
  analysis of the merge was done, and did not ask again in that run.
  Since T111, it waits up to 10 minutes for that analysis and asks again right before the report. Unit tests cover this;
  no live run has shown it yet.
- No run on a real repository has found a real suspected bug.
- The humanize fork was not audited. See [FORKS.md](FORKS.md) for what blocks merges there.
