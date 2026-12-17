# Spikes

Two small scripts that test the riskiest assumptions in `PLAN.md`. They are run by
hand (ticket T04), never by `pnpm check`.

## Resume: does an Omega workflow continue after `kill -9`?

`scripts/spike-resume.ts` runs three tool steps in a checkpointed Omega workflow. Each
step appends its key to `.nightaudit/spike/spike.log`, unless the key is already there,
and then sleeps 20 s. No model is called.

```sh
pnpm spike:resume --reset    # start clean; takes about 60 s if not interrupted
# during step-2, from another terminal:
pkill -9 -f '^node scripts/spike-resume.ts'
pnpm spike:resume            # no --reset: continues from the saved checkpoint
cat .nightaudit/spike/spike.log
```

Without `--reset`, a run that already finished only prints `already finished`.

**Pass:** the second run prints `resuming at step-2`, never mentions `step-1`, ends with
`workflow succeeded` and exits 0. `spike.log` has exactly three lines: `step-1`, `step-2`,
`step-3`.

The step that was running when the process died runs again from its start. Its line is
not repeated because of the idempotency key. Omega's `OMEGA_WORKFLOW_TOOL_JOURNAL_ABSENT`
warning is about this and is expected.

## Bridge: can Omega run headless Tirion?

`scripts/spike-tirion-bridge.ts` runs Tirion through Omega's `CommandSubagentRunner` with
a one-word prompt. It needs `tirion` on `PATH`, signed in, with network access, and makes
one real model request.

```sh
pnpm spike:bridge            # stops by itself after 150 s at most
```

**Pass:** it prints `exit code: 0 (ok)`, `final_text: READY`, `outcome: completed` and a
`session_id`, and exits 0.

On a failure it prints what it could read and exits non-zero, normally with Tirion's exit
code. The codes are mapped in `src/tirion/result.ts`.

## Results

| Spike | Date (UTC) | Result | Notes |
|---|---|---|---|
| resume | | | |
| bridge | | | |
