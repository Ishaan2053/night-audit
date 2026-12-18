# Spikes

Small scripts that test the riskiest assumptions in `PLAN.md`. They are run by
hand, never by `pnpm check`.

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

## SonarQube MCP: does the hosted server answer our client?

`scripts/spike-sonar-mcp.ts` connects to the MCP server of SonarQube Cloud with the client in
`src/sonar/mcp.ts`, lists its tools and calls up to four that only read. It needs network access
and `SONAR_TOKEN` in the environment. Sonar asks for a **user token** here. Both keys are in
`nightaudit.yml`.

```sh
pnpm spike:sonar-mcp --organization <key> --project <key>
# also coverage and duplication of one file, with its path in the repository:
pnpm spike:sonar-mcp --organization <key> --project <key> --file src/utils.ts
```

**Pass:** it prints the tool names and an issue count, ends with `sonar-mcp: PASS` and exits 0.
That means the server has `search_sonar_issues_in_projects` and no call failed. Another tool that
the server lacks is printed as `not offered by the server` and is no failure.

On a failure the last line is `sonar-mcp: FAIL - <reason>` and it exits 1. The token and both keys
are replaced in the output.

## Results

| Spike | Date (UTC) | Result | Notes |
|---|---|---|---|
| resume | 2026-12-17 | PASS | `kill -9` about 5 s into step-2; the second run printed `resuming at step-2` and exited 0 |
| sonar-mcp | 2026-12-18 | PASS | 14 tools on the SonarQube Cloud server, among them `search_sonar_issues_in_projects`; results come as text, with no structured content |
| bridge | 2026-12-17 | PASS | `exit code: 0 (ok)`, `final_text: READY`, `outcome: completed`; well inside the 5 minute limit |

resume: PASS - after `kill -9` during step-2, the second run continued at step-2 without repeating step-1, and `spike.log` has exactly three lines with no duplicates.
bridge: PASS - Omega ran headless Tirion, which answered READY with exit code 0.
sonar-mcp: PASS - the hosted server listed 14 tools for project `ishaan2053_ufo` and answered the issue search without an error.

What these runs do not show:

- The interrupted step itself ran again from its start. Only the idempotency key kept its
  line from being written twice, so effects inside a step still need effect keys.
- The bridge ran one short prompt in `ask` mode. File edits in `build` mode, long runs and
  rate limits are untested.
