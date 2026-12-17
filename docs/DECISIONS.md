# Decisions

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
