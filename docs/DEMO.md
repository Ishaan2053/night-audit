# Demo video

Three minutes or less. The outline is that of `PLAN.md` section 11. Every command below exists in
`src/cli/parser.ts` or `scripts/`; every result named has a record in [ACCEPTANCE.md](ACCEPTANCE.md).

| Time | Show | Say | Have ready |
|---|---|---|---|
| 0:00 | Title, then the first screen of the README | The problem in one sentence, then: "Your agents ship all day. This checks their work all night." Six agents; three can ask Claude for advice, fixed code decides | |
| 0:20 | Tirion building a ticket headless; its pull request with the SonarQube check | Tirion built this, one ticket at a time, and the gate had to pass each time | `.autobuild/build.log`, a merged pull request of this repository, [BUILD_LOG.md](BUILD_LOG.md), [EVIDENCE.md](EVIDENCE.md) (section "Stopped by the quality gate") |
| 0:50 | The acceptance audit on the ufo fork: replayed commit `5cd9e67`, 5 mutants, the survivor on `src/utils.ts:333`, Tirion's test in [pull request #1](https://github.com/Ishaan2053/ufo/pull/1), CI and the gate, the merge | Every test passed, and still nobody would have noticed this change. Now a test does. **The commit is real upstream history, replayed onto our fork.** | [ACCEPTANCE.md](ACCEPTANCE.md) (a): links and numbers. This is a recording of a finished run, see below |
| 1:40 | `scripts/pull-the-plug.sh`: the kill, the restart, the PASS table | `kill -9` in the middle of a repair. It continues, and there is one pull request, not two. **GitHub, SonarQube, Tirion and the test tools are fakes here; git, Omega, the ledger and the kill are real** | a terminal with a large font |
| 2:05 | `nightaudit drill --hostile`, the PASS table only | A fake Tirion cheats once per row; each is parked without a pull request. Same fakes as above | the run finished before recording; cut the wait |
| 2:20 | Morning report of the ufo rehearsal: Markdown on GitHub, its Omega line and **Agents** table, the HTML card, the Slack message | What was audited, what needs a person: here nothing, but 1 change would go unnoticed by the tests | [the report](https://github.com/Ishaan2053/ufo/blob/main/reports/2026-12-17.md); the HTML file and the PNG from `nightaudit report --date 2026-12-17` in the ufo clone |
| 2:45 | Run log, then the SonarQube project page | Hours without a hand on the keyboard, gaps included; the gate is green. Say how long the run shown lasted: two hours until the official run of six exists | `reports/runlog-<date>.md`, the [project page](https://sonarcloud.io/project/overview?id=Ishaan2053_night-audit) |

## Rules for the recording

- Say that the commits are replayed. The README promises it.
- The drill without `--repo` uses a fake GitHub, SonarQube and Tirion. Say so, or record it with `--repo`.
- `nightaudit drill --hostile` fits after the pull-the-plug drill: each row is a fake Tirion that cheats once,
  and each is parked without a pull request. Say that Tirion, GitHub, SonarQube and the test tools are fakes
  there; the guardrails and git are real.
- If `nightaudit demo` is shown, say that Tirion's answers, GitHub and SonarQube are canned there and its pull
  request links lead nowhere. Its suspected bug comes from a canned answer, so it is not a found bug.
- Show a suspected bug only if a run really found one. None has on a real repository so far
  ([ACCEPTANCE.md](ACCEPTANCE.md), open points): say what would happen and leave it out.
- CI and SonarQube take minutes. Cut the waiting, and show that it was cut.
- No secrets on screen: no `env`, no `~/.nightaudit.env`, no Slack webhook settings.

## Before recording

- `5cd9e67` was replayed once on the ufo fork, and the fork's `main` has since been reset to July 2024
  ([FORKS.md](FORKS.md)). The 0:50 part therefore shows the recorded run: pull request #1, its checks and
  the merge on GitHub. Recording it live is untried; see "After the acceptance run" in
  [ACCEPTANCE.md](ACCEPTANCE.md).
- The ufo fork is reset again before the official run, which can remove the rehearsal report from `main`.
  Record the 2:20 part before that, or use the report of the official run.
- A third fork, of `unjs/pathe`, replays 45 upstream commits from `7534c0c`, two of which add SonarQube
  issues (rule `typescript:S8786`). It is the fork on which a run can fix a SonarQube issue; say that
  these issues, too, come from replayed upstream history ([FORKS.md](FORKS.md)).
- Run `scripts/pull-the-plug.sh` and `nightaudit drill --hostile` once before recording. Both need no account.
- Close every terminal and browser tab that shows a token or the Slack webhook.
