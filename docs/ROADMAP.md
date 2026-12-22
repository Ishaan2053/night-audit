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

# Third phase: T79–T92

Planned on Friday Dec 18, 2026, 23:30 IST, after T21–T78 were merged. A review of the code found bugs
that could hurt the official run, claims that say more than the code does, and cheap ways to show more of
Omega and SonarQube. The owner chose to ticket all three groups.

| Group | Tickets | Why |
|---|---|---|
| A. Before the official run | T79 cleanup after a kill, T80 lost connection waits, T81 skipped checks are no pass, T82 interrupted Slack post, T83 retried fix is pushed, T84 doctor checks WSL, T93 third fork (pathe) | Each was confirmed in the code. T79 matters for the pull-the-plug part of the video: after `kill -9` the old Tirion kept running next to the new one |
| B. Say what the code does | T85 bots are not agents, "likely equivalent" only with a verdict; T86 the analyst shows its SonarQube calls; T87 "six stages, three agents" | A judge who reads the code would find these. The rehearsal report called 16 Renovate updates "agent-written" |
| C. Show Omega and SonarQube | T88 spans in Omega traces, T89 repair-brief agent after a failed gate, T90 SonarQube confirms fixes and hotspots, T91 workflow diagram and guardrails, T92 Omega evals | T89 is the organisers' shape: an agent reads SonarQube's failed conditions and hands the repair to Tirion |

Checked before ticketing: `withCustomSpan`, `workflowToMermaid`, `GuardrailPolicy.builtin: "secrets"` and
`EvalRunner` in `@future-agi/omega-core` 1.4.0; `api/hotspots/search` (no `branch` parameter on SonarQube
Cloud) and `api/issues/search` with `issues=` in SonarQube Cloud's `api/webservices/list`. Unconfirmed:
whether `withCustomSpan` records inside a workflow tool step; T88 proves it first and stops if not.

Not ticketed: Future AGI keys. The owner creates `FI_API_KEY` and `FI_SECRET_KEY`; without them T88's spans
stay in the local trace.

## Replay supply with SonarQube issues

No live run has fixed a SonarQube issue yet. The operator searched the upstream histories with the
open-source SonarJS rules (eslint-plugin-sonarjs) and Python linters, on changed lines only.

- All three projects use the organisation's default profile, "Sonar way core" (256 TypeScript rules,
  almost only bugs and security). Nothing left in ufo's or humanize's history raises an issue it checks.
  ufo would gain 2 minor issues (a TODO, `match` instead of `exec`) only with "Sonar way comprehensive",
  at the cost of noise in the official run, so its profile stays as it is.
- `unjs/pathe` has `1492827` and `55a21be` (July 2026), which add 6 regular expressions with super-linear
  runtime, rule `typescript:S8786`, which the default profile has (it is already open on ufo). Its window of
  45 commits from `7534c0c` has 18 that touch `src/`, many of them fixes. It becomes the third fork (T93)
  and has its own rehearsal on Saturday night; it is the source of the video's SonarQube scene.
- Others found, not used: unjs/cookie-es and unjs/rou3 (cognitive complexity; need "Sonar way extended"),
  unjs/ohash `7ee55cb` (S8786, one hit).

## Plan to the freeze

| When | Build | Live |
|---|---|---|
| Sat Dec 19, morning | T79–T87, about 3 hours | |
| Sat, afternoon | T88–T92, about 2 hours. If late, drop T92, then T91 | |
| Sat, afternoon | | Set up the pathe fork once T93 is merged |
| Sat night | stopped | Rehearsal of 2 hours or more on pathe, with a kill |
| **Sun Dec 20** | Fixes. **Feature freeze at night** | 6-hour rehearsal |

# Fourth phase: T94–T97

Planned on Saturday Dec 19, 2026, 19:30 IST, before the feature freeze. Small changes that a judge sees, chosen by
the owner: T94 a run log that opens with how long the run lasted and collapses empty steps (it is the
qualification evidence), T95 `run --hours` keeps the machine awake, T96 the `nightaudit.yml` comments match the
code (`review: true # not used yet` was wrong), T97 reports and run logs say which versions made them.
Dropped: a report time zone (the operator sets `TZ`), a Future AGI trace link (API not confirmed), `status --watch`.

# Sunday Dec 20: T98 and the freeze

The pathe run of Saturday night (03:10–11:15 IST) ran 8 h 4 min with no restarts or gaps, and is the rehearsed
run. Its SonarQube scene did not happen: the replay started with `--from 7534c0c`, which skips that commit, so
upstream's basename fix never reached the fork and upstream's own tests failed from `1492827` on. Main went red
and SonarQube stopped analysing. The window now starts at `c885fe6`. The owner skipped a second pathe rehearsal
and the 6-hour ufo rehearsal (ufo was rehearsed with two `kill -9` on Dec 17). The one fix before the freeze is
T98: two CI repairs committed `.pnpm-store/` and were parked.

# Monday Dec 21: T99–T101

After the official run (8 h on ufo, passed), a review of both nights' logs found three bugs, fixed on the spare
day by the owner's choice: T99 the analyst's coverage tool sent fields the SonarQube MCP server refuses, so no
brief had coverage; T100 Tirion is not told which test constructs are refused, so good tests were parked with a
wrong reason; T101 replay accepts a start commit that the repository does not have (what cost the pathe scene).
Then the pathe SonarQube scene is run again, without a kill.

Then, by the owner's choice instead of the pathe rehearsal: T102 makes a timeout test independent of the
machine's load, T103 redesigns the morning card and trims the Slack message, T104 gives the README a first
screen and moves the reference into `docs/GUIDE.md`. A one-hour pathe run afterwards checks T99 and the new card live.

# Tuesday Dec 22: T109–T119

An audit of the finished project found three bugs, statements in the guide that are no longer true, and settings that a
real team would miss. The owner chose to ticket all of them after the freeze. The bugs come first, so that the build can
stop after any ticket.

| Tickets | Why |
|---|---|
| T109–T111 bugs | The cleanup after a crash stopped processes of another run; old tests that time out were reported as suspected bugs (pathe#14); fixed SonarQube issues were reported as not confirmed (pathe#13) |
| T112 guide | It said that no real run had fixed a SonarQube issue |
| T113–T118 settings | Reports on a branch of their own for a protected `main`, `scope.exclude`, which SonarQube issues are fixed, labels and reviewers, Tirion's model and the wait for CI, Slack only when something needs a person |
| T119 report | What each merge protects, what went wrong, less noise. The official report is rebuilt from its ledger afterwards |

Until T109 is merged, only one Night Audit command may run at a time on a machine. The official run stays the one of
Dec 21, made before these changes. Every new setting keeps today's behaviour by default. T20 now lists only what is left: the evidence, the video and the submission.
