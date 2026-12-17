# Acceptance

End-to-end checks of Night Audit. They use real services, so they run only with `NIGHTAUDIT_LIVE=1`;
`pnpm check` skips them.

| | Check | Result on 2026-12-17 |
|---|---|---|
| (a) | ufo fork: replay `5cd9e67`, audit, merge | **Pass** on the second try, with 5 mutants instead of 17. See below |
| (b) | py-sample through the Python adapter | **Pass** outside Tirion's shell sandbox |
| (c) | The pull-the-plug drill | **Pass** |
| | `init` and a short `run` on this repository | **Works**, but the commit had nothing to mutate |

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
`reason` says why. Added in T37 and not run yet.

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

## Open points

- The official run of at least 6 hours is ticket T20. Nothing here ran longer than 5 minutes.
- No run on a real repository has had a SonarQube issue to fix, or a suspected bug.
- The humanize fork was not audited. See [FORKS.md](FORKS.md) for what blocks merges there.
