# Night Audit, night of 2026-12-18

5 items need you: 3 pull requests, 2 parked commits.

## Needs you

A parked commit is one that Night Audit gave up on and did not finish.

- Pull request waiting: [#12](https://github.com/acme/shop/pull/12) SonarQube fix for `5555555`: `sources changed`; repair: `repaired once after: CI is not green`
- Pull request waiting: [#14](https://github.com/acme/shop/pull/14) SonarQube fix for `8888888`: `the commit is parked`; parked: `the SonarQube quality gate did not pass`
- Pull request waiting: [#15](https://github.com/acme/shop/pull/15) tests for `9999999`: `the commit is parked`; repair: `one repair was tried: Tirion changed nothing`; parked: `CI is not green`
- Parked: `6666666` gatekeeper: `https://github.com/acme/shop/pull/13: suspected bug`
- Parked: `ddddddd` mutator: `the baseline tests fail`

## Merged

- `Add units`: 1 change at `src/price.ts:333` that no test noticed is now caught. [#11](https://github.com/acme/shop/pull/11)

| | |
|---|---|
| Commits audited | 8 (7 human, 1 agent-written), 0 with code in scope |
| Mutants | 8 generated, 3 killed, 5 survived |
| New tests | 2 pull requests, 1 merged, killing 1 surviving mutant |
| SonarQube issues | 6 found, 0 fixed and confirmed closed by SonarQube, 5 waiting |
| Pull requests waiting | 3 |
| Suspected bugs | 0 |
| Commits parked | 4 |
| Budget used | 12 minutes, 8 mutants, 8 Tirion runs |
| Time used | working 12 min, waiting 0 s |

## Evidence

For each fix, what the ledger has, from the finding to the decision. What it does not have reads not recorded.

- `5555555` tests: survivor `src/price.ts:333` -> Omega step `5555555-fixer` -> Tirion `sess_m1` -> [#11](https://github.com/acme/shop/pull/11) -> CI passed -> gate passed -> merged: `CI and the quality gate passed, and only tests changed`
- `5555555` SonarQube fix: SonarQube issues `src/price.ts:4` +4 more -> Omega step `5555555-fixer` -> Tirion `sess_a1`, `sess_a2` -> [#12](https://github.com/acme/shop/pull/12) -> repaired once -> CI passed -> gate passed -> waiting: `sources changed`
- `6666666` tests: survivor `src/price.ts:30` -> Omega step `6666666-fixer` -> Tirion `sess_b1` -> [#13](https://github.com/acme/shop/pull/13) -> suspected bug, waits for you
- `7777777` tests: survivors `src/price.ts:5`, `src/price.ts:6` -> Omega step `7777777-fixer` -> Tirion `sess_u1` -> Tirion found nothing it could change: `2 mutants unkilled, skipped: likely equivalent`
- `8888888` SonarQube fix: SonarQube issue `src/price.ts:4` -> Omega step `8888888-fixer` -> Tirion `sess_g1` -> [#14](https://github.com/acme/shop/pull/14) -> CI passed -> gate failed -> parked: `the SonarQube quality gate did not pass`
- `9999999` tests: survivor `src/price.ts:7` -> Omega step `9999999-fixer` -> Tirion `sess_r1` -> [#15](https://github.com/acme/shop/pull/15) -> one repair tried -> CI failed: `unit` -> gate not asked -> parked: `CI is not green`
- `ddddddd`: parked at mutator: `the baseline tests fail`
- 2 commits: nothing found

## Surviving mutants

No test notices these changes. Each line says why the mutant is left. A verdict of equivalence is shown only when the triage agent gave one, and it is an opinion. That Tirion tried and failed to kill a mutant does not prove that it is equivalent to the original code.

- `src/price.ts:30` `Regex` replaced with `/x/` in `6666666`: Tirion could not kill it
- `src/price.ts:5` `Regex` replaced with `/x/` in `7777777`: Tirion could not kill it
- `src/price.ts:6` `Regex` replaced with `/x/` in `7777777`: Tirion could not kill it
- `src/price.ts:7` `Regex` replaced with `/x/` in `9999999`: Tirion could not kill it

## Commits

<details>
<summary>8 commits</summary>

- `5555555` (agent) `Add units`
- `6666666` (human) `Add discounts`
- `7777777` (human) `Tweak`
- `8888888` (human) `Refactor`
- `9999999` (human) `Speed up`
- `aaaaaaa` (human) `Docs`
- `ccccccc` (human) `More docs`
- `ddddddd` (human) `Broken`

</details>
