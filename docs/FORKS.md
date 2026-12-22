# Demo forks

These forks exist only for the Night Audit demo. `scripts/setup-forks.sh` creates them and prints the
table below; it is safe to run again. State on 2026-12-17:

| Fork | SonarQube project | `main` | CI | Quality gate |
|---|---|---|---|---|
| [Ishaan2053/ufo](https://github.com/Ishaan2053/ufo) | [`ishaan2053_ufo`](https://sonarcloud.io/project/overview?id=ishaan2053_ufo) | `f6990bc8c24f8980e90f521dbeeb8cf9b19f997b` | [success](https://github.com/Ishaan2053/ufo/actions/runs/50042222224) | OK |
| [Ishaan2053/humanize](https://github.com/Ishaan2053/humanize) | [`ishaan2053_humanize`](https://sonarcloud.io/project/overview?id=ishaan2053_humanize) | `7c1d7add3802fd0d310ac7935573e2def8aac1f3` | [success](https://github.com/Ishaan2053/humanize/actions/runs/50042521581) | OK |
| [Ishaan2053/pathe](https://github.com/Ishaan2053/pathe) | [`ishaan2053_pathe`](https://sonarcloud.io/project/overview?id=ishaan2053_pathe) | `b9c147285453c8c5d2073401943eefd88d8756f1` | [success](https://github.com/Ishaan2053/pathe/actions/runs/50493898152) | OK |

The pathe fork is set up on its own, without touching the others: `scripts/setup-forks.sh --only pathe`. It was set up on 2026-12-19.

- "CI" is the `Night Audit CI` workflow only. Other workflows of humanize fail, see below.
- The gate judges new code, and `main` has none yet: `OK` comes from a second analysis of the same
  commit. Older issues do not count (ufo has 2, humanize has 3).
- Clones are in `~/code/forks/`, with the original project as the remote `upstream`.

## Replay

`main` of the ufo fork is the parent of upstream commit `5cd9e67` plus one setup commit, so the first
replayed commit is that fix:

```sh
cd ~/code/forks/ufo
node ~/code/night-audit/src/cli/index.ts replay --upstream upstream/main \
  --from a7b94e69ff6159de8ddfd4940c90db4708c0d67e --once
```

This was done on 2026-12-17 (see [ACCEPTANCE.md](ACCEPTANCE.md)), so `main` is now ahead of the table.

**Only two upstream commits could be replayed on ufo**: `5cd9e67`, now used, and the release `f06c800`.
Humanize was at the tip of upstream when it was set up, so it has nothing to replay. A longer run needs a
`main` that starts further back, see the next section.

### pathe, the third fork

ufo and humanize use the profile "Sonar way core", and nothing left in their replayable history raises an
issue it checks, so a run there has no SonarQube issue to fix. In `unjs/pathe`, the upstream commits
`1492827` (2 hits) and `55a21be` (4 hits) add regular expressions with super-linear runtime (rule
`typescript:S8786`, in "Sonar way core"), so the issues the fixer meets come from real upstream history.

`main` of the pathe fork is the parent of `7534c0c` (`c885fe6`) plus one setup commit with the agents on.
The replay window is the 45 first-parent commits from `7534c0c` to upstream's tip `bc7477a`; 18 of them
touch `src/`:

```sh
cd ~/code/forks/pathe
node ~/code/night-audit/src/cli/index.ts replay --upstream upstream/main \
  --from c885fe6adf89b7e54b445a219d54f7602ca92e84 --count 45
```

**The SonarQube scene of Dec 22 used only the last 5 commits.** Upstream's `c55706e` removes `src/path.ts`, which tests that
Night Audit had added to the fork import, so replaying the whole window breaks CI. `main` was therefore set to `a8b4840`
(an upstream commit) plus the setup, `merge: all` and 60 minutes per commit (`9937366`), and the replay was
`--from a8b484075fed602ac68080e93f253cf0bf30e239 --count 5 --interval 4m`. The earlier states of `main` are kept as `archive-*`
branches. Results: [ACCEPTANCE.md](ACCEPTANCE.md), "SonarQube scene on pathe".

**pathe uses `merge: all`**, unlike the other forks (`tests-only`), so that a fix for a SonarQube issue, which changes source code, can merge once CI and the quality gate pass. This shows the whole loop in the demo; the default stays `tests-only`.

pathe's own `test` script runs `pnpm lint` first; the `Night Audit CI` workflow and the adapter run
`vitest run` directly, as for ufo.

## Reset

`scripts/reset-forks.sh` moves `main` back, so that there is enough to replay. **It force-pushes: only the
operator runs it**, with no `run` or `replay` active until it has ended. It was run on both forks on
2026-12-18, see below. It needs the clones and the same three variables as `setup-forks.sh`.

```sh
scripts/reset-forks.sh --dry-run            # prints every command that would change something
scripts/reset-forks.sh --yes                # both forks
scripts/reset-forks.sh --yes --only ufo     # or humanize, or pathe
```

| Fork | `main` becomes one setup commit on |
|---|---|
| ufo | `f2857c73037af061718a777f521533432ac52504` (July 2024) |
| humanize | `471cd9b3492318ef639973d29ba929ca458068db` |
| pathe | `c885fe6adf89b7e54b445a219d54f7602ca92e84` (the parent of `7534c0c`) |

What happens to each fork:

- The setup commit switches the agents on (`agents.model: claude-plan`). It is kept as the branch
  `nightaudit-base`, and every later reset uses it again. To get a new one, for example after a change to
  `nightaudit init`, delete that branch on the fork first.
- The old `main` stays on the fork as `archive-<date>-<short sha>`.
- Open pull requests from `nightaudit/*` are closed and those branches deleted, on the fork and in the clone.
- Every workflow except `Night Audit CI` is disabled.
- `reports/` and `.nightaudit/` of the clone move to `.nightaudit-archive/<timestamp>/`; `.nightaudit/tools/`
  stays. The clone is then on the new `main`.
- The script waits for CI and for the SonarQube analysis of the new `main`, then prints the commands for
  `run` and `replay`. Start `run` first.

It stops before any change when GitHub names another parent, when the clone has uncommitted changes or
commits on `main` that the fork lacks, when a run or replay holds its ledger, or when `nightaudit-base`
starts from another commit. If it stops later, fix the cause and run it again.

### Reset on 2026-12-18

| Fork | New `main` | On | Old `main` kept as | CI |
|---|---|---|---|---|
| ufo | `6510f11714b09a4d164f9715bdfe50855a551ebd` | `f2857c7` | `archive-2026-12-18-28f3499` | [success](https://github.com/Ishaan2053/ufo/actions/runs/50211322944) |
| humanize | `4a693646134871451f3ba0047f5e90b93c068c57` | `471cd9b` | `archive-2026-12-18-7c1d7ad` | [success](https://github.com/Ishaan2053/humanize/actions/runs/50211550015) |

The quality gate was OK on both. The first rehearsal then replayed 30 commits onto ufo (see
[ACCEPTANCE.md](ACCEPTANCE.md)), so ufo is reset again with `--only ufo` before the official run.

## Needs a human

The APIs refused nothing: automatic analysis was switched off by command on both projects, and the
scans from CI were accepted.

**Night Audit cannot merge on the humanize fork** while these upstream workflows are on, because it merges
only when every check on a pull request passes. `scripts/reset-forks.sh` disables them, with all other
workflows of upstream. Instead of disabling them, the fork's `nightaudit.yml` can list the checks that count,
`requiredChecks: [test-and-scan]`; then the upstream workflows may stay red without blocking a merge:

| Workflow | Why it fails on the fork |
|---|---|
| Benchmark | CodSpeed answers 401 Unauthorized |
| Lint | Its `lint` and `lockfile` jobs reject the generated `nightaudit.yml`; its actions are not in `actions.lock` |
| Require PR label | Not seen yet; it is meant to fail on pull requests without a label, and Night Audit sets none |

To switch them off without a reset: https://github.com/Ishaan2053/humanize > **Actions** > choose the workflow in the
left sidebar > **...** (top right) > **Disable workflow**. Repeat for each of the three. The ufo fork
has no failing workflow; its first pull request passed every check and was merged.
