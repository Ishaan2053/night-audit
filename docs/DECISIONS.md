# Decisions

## T03: Omega checkpoints

- The cookbook imports `@omega/core`; the published package is `@future-agi/omega-core`.
- We save each workflow checkpoint to a file ourselves through the runner's `onCheckpoint`
  option (write, then rename) and continue with `AgentWorkflowRunner.resume`. Recipe 39
  does the same through `onEvent`.
- A step that was running when the process died runs again on resume, so every effect
  inside a step needs an idempotency key.
