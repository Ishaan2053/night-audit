# Roadmap: second phase

Planned on Thursday Dec 17, 2026. T00–T19 built the product; this is the plan for T21–T78. Times are IST.

## Goals, in this order

1. An official run and a demo that do not fail.
2. Deeper use of Omega, Tirion and SonarQube, where a judge can see it.
3. The best morning report.
4. A product that is useful after the hackathon: open source, with a paid tier later.

## Shortlist

0, + and ++ are the expected effect. "Qualifies": lowers the risk of missing a qualification item.

| # | Idea | Qualifies | Tirion + Sonar | Omega | Together | Leave running | Video | Report | After | Tickets |
|---|---|---|---|---|---|---|---|---|---|---|
| 1 | Replay supply: fork reset, preview, skip commits without code | yes | 0 | 0 | 0 | + | ++ | + | 0 | T22, T36, T38, T71 |
| 2 | Retry machine failures, wait out plan limits, `retry` | yes | + | 0 | + | ++ | 0 | + | ++ | T23–T27 |
| 3 | `doctor` | yes | 0 | 0 | 0 | ++ | + | 0 | ++ | T51–T53 |
| 4 | `--hours` survives a kill; run log and HTML are committed | yes | 0 | + | 0 | ++ | + | + | + | T28–T30 |
| 5 | Claude plan as an Omega model; SonarQube MCP client | no | 0 | + | + | 0 | 0 | 0 | 0 | T37, T39 |
| 6 | Analyst agent writes a brief for Tirion from SonarQube data | no | ++ | ++ | ++ | 0 | ++ | + | + | T40, T41 |
| 7 | A failed gate goes back to Tirion once | no | ++ | + | ++ | ++ | ++ | + | ++ | T45–T47 |
| 8 | Reviewer agent checks Tirion's change before the pull request | no | + | ++ | ++ | ++ | + | + | ++ | T48–T50 |
| 9 | Mutant triage agent | no | + | ++ | + | + | 0 | + | ++ | T42 |
| 10 | Report: headline, what needs you, reproduce command, evidence chain | no | + | + | ++ | + | ++ | ++ | + | T31, T54, T56–T58 |
| 11 | Trends across nights | no | 0 | 0 | 0 | + | + | ++ | ++ | T59 |
| 12 | `demo` without accounts | no | 0 | + | 0 | + | + | 0 | ++ | T64–T66 |
| 13 | Omega tracing and a budget for model calls | no | 0 | ++ | 0 | + | + | + | + | T21, T43, T44 |
| 14 | Slack message with blocks and links | no | 0 | 0 | 0 | + | + | + | + | T60 |
| 15 | Report card as a picture | no | 0 | 0 | 0 | 0 | + | + | 0 | T61, T62 |
| 16 | Start with `npx` from GitHub | no | 0 | 0 | 0 | + | 0 | 0 | ++ | T67 |
| 17 | Fuzzing, a GitHub Action for the demo, more test runners | no | 0 | 0 | 0 | + | 0 | 0 | ++ | T68, T69, T72–T75 |
| 18 | Audit this repository's own Tirion-built commits | no | ++ | + | ++ | ++ | ++ | + | + | T33–T35 |
| 19 | Hostile drill: a cheating Tirion is refused | no | + | 0 | + | ++ | ++ | 0 | ++ | T32, T63 |
| 20 | Build evidence page | no | ++ | 0 | + | 0 | ++ | 0 | 0 | T77 |
| 21 | Remember tried mutants across nights | no | 0 | ++ | 0 | + | 0 | + | ++ | T70 |

Added while checking the code: T76 (`requiredChecks`) and T78 (final docs).

## What was chosen, and why

All 21. Building is cheap here: the tickets so far took about 16 minutes each. Live checks are the bottleneck,
so the order puts everything that the official run needs first and stops for a rehearsal at T55.

Decisions by the owner:

- The reviewer advises. It can send work back once, but never blocks a merge; an objection is shown.
- Agents use the Claude plan, the same as Tirion. No API key.
- The demo forks may be reset. Their old `main` is kept as an archive branch, and foreign workflows are off.
- Night Audit may merge tests-only pull requests into this repository, while the build is stopped.
- The report card is committed. Reports go to Slack only. `npx` runs from GitHub, not from npm.

Found while planning:

- Most texts of a Claude plan limit were not recognised, so commits would have been parked for good (T25).
- Some humanize commits looked audited although no mutant was tested (T22).
- This repository's suite was too slow for StrykerJS's fixed limit of 5 minutes (T34).
- About 6 of the 53 ufo commits leave survivors. The official run therefore replays all, not 18.
- A custom Omega `ModelProvider` on the Claude plan worked in three real calls.

## Dropped or left for later

| Idea | Why |
|---|---|
| SonarQube access for the nightly Tirion | It would need a secret that Tirion must not have, and the hosted server cannot check unpushed changes. #7 does the same job |
| Sonar Vortex | Not needed, as the organisers confirmed |
| A nightly GitHub Action | A Claude plan cannot sign in on a hosted runner, and a job ends after 6 hours |
| Publishing to npm, email reports | After the hackathon |
| Monorepos, other languages | After the hackathon |

If time runs short, drop from the end: T72–T75 first, then T68–T71.

## Plan to the freeze

| When | Build | Live |
|---|---|---|
| Thu night, Fri | T21–T54, about 9 hours | |
| Fri evening | stopped | T55: live checks, fork reset, 2-hour rehearsal on ufo with a kill |
| Fri night, Sat | T56–T78, about 6 hours | |
| Sat night | stopped | Rehearsal of 2 hours or more on humanize; self-audit of this repository |
| **Sun Dec 20** | Fixes. **Feature freeze at night** | 6-hour rehearsal on ufo |
| Mon Dec 21 | Fixes only | Official run over night |
| Tue Dec 22 | | Spare run, docs, gate green, video takes |
| Wed Dec 23 | | Video, submit before 11:59 PM |

Build and rehearsal never run at the same time: they share the Claude plan and about 7 GB of memory.

## Not confirmed yet

T55 checks these: the hosted SonarQube MCP server on the Free plan, the real `claude` through Omega's
command runner, CI on the old fork commits, and how many commits per hour the laptop can audit.
