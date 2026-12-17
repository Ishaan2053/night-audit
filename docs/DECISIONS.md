# Decisions

## T03: Omega checkpoints

- The cookbook imports `@omega/core`; the published package is `@future-agi/omega-core`.
- We save each workflow checkpoint to a file ourselves through the runner's `onCheckpoint`
  option (write, then rename) and continue with `AgentWorkflowRunner.resume`. Recipe 39
  does the same through `onEvent`.
- A step that was running when the process died runs again on resume, so every effect
  inside a step needs an idempotency key.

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
