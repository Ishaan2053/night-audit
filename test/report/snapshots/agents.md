# Night Audit, night of 2026-12-18

| | |
|---|---|
| Commits audited | 3 (1 agent-written, 1 human, 1 unknown), 1 not finished yet |
| Mutants | 22 generated, 18 killed, 3 survived, 1 inconclusive |
| New tests | 1 pull request, 1 merged, killing 1 surviving mutant |
| SonarQube issues | 1 found, 0 fixed, 1 with a fix waiting |
| Pull requests waiting | 1 |
| Suspected bugs | 1 |
| Commits parked | 2 |
| Budget used | 17 minutes, 22 mutants, 3 Tirion runs |
| Omega | 4 agent runs, 7 model calls, 41k tokens, 2 used fixed rules |

## Suspected bugs

New tests fail on the current code. They were not edited to pass: please check who is right.

- `test/price.test.ts: never goes below 0` fails on `2222222`, see [#3](https://github.com/acme/shop/pull/3)

  ```text
  expected 0

  '''
  got <-5>
  ```

## Pull requests waiting

- [#2](https://github.com/acme/shop/pull/2) SonarQube fix for `1111111`: `sources changed`

## Parked

Night Audit gave up on these commits and did not finish them.

- `2222222` gatekeeper: `https://github.com/acme/shop/pull/3: suspected bug`
- `3333333` intake: `git fetch failed fatal:`

## Merged

- [#1](https://github.com/acme/shop/pull/1) tests for `1111111`: `CI and the quality gate passed, and only tests changed`

## Surviving mutants

No test notices these changes. Those that Tirion tried to kill are likely equivalent to the original code.

- `src/price.ts:9` `Regex` replaced with `"<i>"` in `1111111`
- `src/price.ts:30` `Regex` replaced with `/x/` in `2222222`

## Unstable tests

These tests gave different results on the same code and were not trusted.

- `test/net.test.ts: times out`

## Limits of this report

- 5 changed lines not mutated: the budget was used up.
- 1 killed mutant may have been killed by an unstable test.
- 1 mutant without a result: only unstable tests failed, or the tool had an error.

## Commits

- `1111111` (agent) `Round prices <b>up</b> & @everyone 'now'`
- `2222222` (human) `Add discounts`
- `3333333` (unknown)
