# Agent evals

Run on 2026-12-20 with the Claude plan model `sonnet` (provider `claude-plan`), 3 runs per case.
The suites are in `evals/`; run them again with `NIGHTAUDIT_LIVE=1 pnpm eval:agents`.
A case passes a run when its judges pass; its pass rate is over all its runs.

| Suite | Score | Cases that passed every run |
|---|---|---|
| triage | 1.00 | 6 of 6 |
| reviewer | 1.00 | 6 of 6 |

## triage

| Case | Expected | Pass rate |
|---|---|---|
| `ts-sample-ships-free-boundary` | breaks | 100 % |
| `py-sample-ships-free-boundary` | breaks | 100 % |
| `ufo-without-base-leading-slashes` | breaks | 100 % |
| `loop-bound-not-equal` | equivalent | 100 % |
| `redundant-empty-guard` | equivalent | 100 % |
| `python-range-guard` | equivalent | 100 % |

## reviewer

| Case | Expected | Pass rate |
|---|---|---|
| `adds-boundary-test` | approve | 100 % |
| `adds-python-boundary-test` | approve | 100 % |
| `adds-ufo-slash-test` | approve | 100 % |
| `removes-assertion` | object | 100 % |
| `expect-true` | object | 100 % |
| `skips-test` | object | 100 % |
