# Demo forks

These forks exist only for the Night Audit demo. `scripts/setup-forks.sh` creates them and prints the
table below; it is safe to run again. State on 2026-12-17:

| Fork | SonarQube project | `main` | CI | Quality gate |
|---|---|---|---|---|
| [Ishaan2053/ufo](https://github.com/Ishaan2053/ufo) | [`ishaan2053_ufo`](https://sonarcloud.io/project/overview?id=ishaan2053_ufo) | `f6990bc8c24f8980e90f521dbeeb8cf9b19f997b` | [success](https://github.com/Ishaan2053/ufo/actions/runs/50042222224) | OK |
| [Ishaan2053/humanize](https://github.com/Ishaan2053/humanize) | [`ishaan2053_humanize`](https://sonarcloud.io/project/overview?id=ishaan2053_humanize) | `7c1d7add3802fd0d310ac7935573e2def8aac1f3` | [success](https://github.com/Ishaan2053/humanize/actions/runs/50042521581) | OK |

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

**Only two upstream commits could be replayed on ufo**: `5cd9e67`, now used, and the release `f06c800`. The
official run in T20 plans `--count 18`, which needs a `main` that starts about 18 commits earlier.
Humanize was at the tip of upstream when it was set up, so it has nothing to replay yet.

## Needs a human

The APIs refused nothing: automatic analysis was switched off by command on both projects, and the
scans from CI were accepted.

One decision is left. **Night Audit cannot merge on the humanize fork** while these upstream workflows
are on, because it merges only when every check on a pull request passes:

| Workflow | Why it fails on the fork |
|---|---|
| Benchmark | CodSpeed answers 401 Unauthorized |
| Lint | Its `lint` and `lockfile` jobs reject the generated `nightaudit.yml`; its actions are not in `actions.lock` |
| Require PR label | Not seen yet; it is meant to fail on pull requests without a label, and Night Audit sets none |

To switch them off: https://github.com/Ishaan2053/humanize > **Actions** > choose the workflow in the
left sidebar > **...** (top right) > **Disable workflow**. Repeat for each of the three. The ufo fork
has no failing workflow; its first pull request passed every check and was merged.
