# Night Audit, night of 2026-12-18

1 suspected bug and 2 more items need you. 3 commits audited, 1 test pull request merged. 1 commit is not finished yet.

## Needs you

A suspected bug is a new test that fails on the current code. It was not edited to pass: please check who is right. A parked commit is one that Night Audit gave up on and did not finish.

- Suspected bug: `test/price.test.ts: never goes below 0` fails on `2222222`, see [#3](https://github.com/acme/shop/pull/3)

  ```sh
  gh pr checkout https://github.com/acme/shop/pull/3 && pnpm install && pnpm exec vitest run test/price.test.ts
  ```

  ```text
  expected 0

  '''
  got <-5>
  ```

- Pull request waiting: [#2](https://github.com/acme/shop/pull/2) SonarQube fix for `1111111`: `sources changed`
- Parked: `3333333` intake: `git fetch failed fatal:`

## Merged

- `Round prices <b>up</b> & @everyone 'now'`: 1 change at `src/price.ts:3` that no test noticed is now caught. [#1](https://github.com/acme/shop/pull/1)

## What went wrong

- Agents without an answer, so that the fixed rules decided: analyst 2 times, triage 2 times, reviewer 1 time.

| | |
|---|---|
| Commits audited | 3 (1 human, 1 agent-written, 1 unknown), 2 with code in scope, 1 not finished yet |
| Mutants | 22 generated, 18 killed, 3 survived, 1 inconclusive |
| New tests | 1 pull request, 1 merged, killing 1 surviving mutant |
| SonarQube issues | 1 found, 0 fixed and confirmed closed by SonarQube, 1 waiting |
| Pull requests waiting | 1 |
| Suspected bugs | 1 |
| Commits parked | 2 |
| Budget used | 17 minutes, 22 mutants, 3 Tirion runs |
| Time used | working 17 min, waiting 0 s |
| Omega | 5 agent runs, 7 model calls, 0 tokens, 5 used fixed rules |

## Evidence

For each fix, what the ledger has, from the finding to the decision. What it does not have reads not recorded.

- `1111111` tests: survivors `src/price.ts:3`, `src/price.ts:9` -> Omega step `1111111-fixer` -> Tirion session not recorded -> [#1](https://github.com/acme/shop/pull/1) -> CI not recorded -> gate not recorded -> merged: `CI and the quality gate passed, and only tests changed`
- `1111111` SonarQube fix: SonarQube issue `src/price.ts:4` -> Omega step `1111111-fixer` -> Tirion session not recorded -> [#2](https://github.com/acme/shop/pull/2) -> CI not recorded -> gate not recorded -> waiting: `sources changed`
- `2222222` tests: survivor `src/price.ts:30` -> Omega step `2222222-fixer` -> Tirion session not recorded -> [#3](https://github.com/acme/shop/pull/3) -> suspected bug, waits for you
- `3333333`: parked at intake: `git fetch failed fatal:`

## Surviving mutants

No test notices these changes. Each line says why the mutant is left. A verdict of equivalence is shown only when the triage agent gave one, and it is an opinion. That Tirion tried and failed to kill a mutant does not prove that it is equivalent to the original code.

- `src/price.ts:9` `Regex` replaced with `"<i>"` in `1111111`: Tirion could not kill it
- `src/price.ts:30` `Regex` replaced with `/x/` in `2222222`: undecided: the new test failed on the current code

## Unstable tests

These tests gave different results on the same code and were not trusted.

- `test/net.test.ts: times out`

## Analyst brief

The advice that the Analyst's agent gave Tirion for each commit with a finding, and who wrote it.

- `1111111`: fixed rules (`claude reported an error`)
- `2222222`: fixed rules (`claude reported an error`)

## Agents

Who answered for each agent of Omega: a model, or the fixed rules when there was no answer. An agent that was not needed for a commit is not counted, and one that did not run is not listed. Guardrail blocks are runs that Omega's no-secrets guardrail refused; the fixed rules decided those too.

| Agent | Commits | Model | Fixed rules | Guardrail blocks | Calls | Tokens | Last reason for fixed rules |
| --- | --- | --- | --- | --- | --- | --- | --- |
| analyst | 2 | 0 | 2 | 0 | 4 | 0 | `claude reported an error` |
| triage | 2 | 0 | 2 | 0 | 2 | 0 | `claude reported an error` |
| reviewer | 1 | 0 | 1 | 0 | 1 | 0 | `claude reported an error` |

## Limits of this report

- 5 changed lines not mutated: the budget was used up.
- 1 killed mutant may have been killed by an unstable test.
- 1 mutant without a result: only unstable tests failed, or the tool had an error.

## Commits

<details>
<summary>3 commits</summary>

- `1111111` (agent) `Round prices <b>up</b> & @everyone 'now'`
- `2222222` (human) `Add discounts`
- `3333333` (unknown)

</details>
