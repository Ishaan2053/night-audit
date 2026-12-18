# Demo video

Three minutes or less. The outline is that of `PLAN.md` section 11.

| Time | Show | Say | Have ready |
|---|---|---|---|
| 0:00 | Title, then the README | The problem in one sentence, then: "Your agents ship all day. This checks their work all night." | |
| 0:20 | Tirion building a ticket headless; its pull request with the SonarQube check | Tirion built this, one ticket at a time, and the gate had to pass each time | `.autobuild/build.log`, a merged pull request of this repository, `docs/BUILD_LOG.md`, [EVIDENCE.md](EVIDENCE.md) (section "Stopped by the quality gate") |
| 0:55 | `nightaudit run` on the ufo fork: commit `5cd9e67`, its mutants, the survivor on line 333, the new test, the gate, the merge | Every test passed, and still nobody would have noticed this change. Now a test does. **The commit is real upstream history, replayed onto our fork.** | [ACCEPTANCE.md](ACCEPTANCE.md) (a): links and numbers |
| 1:50 | `scripts/pull-the-plug.sh`: the kill, the restart, the PASS table | `kill -9` in the middle of a repair. It continues, and there is one pull request, not two. | a terminal with a large font |
| 2:20 | Morning report: Markdown on GitHub, the Slack message, the HTML card; a parked suspected bug | What was audited, what was merged, what needs a person | the report of the official run |
| 2:45 | Run log of the six hours, then the SonarQube project page | Six hours without a hand on the keyboard, gaps included; the gate is green | `reports/runlog-<date>.md`, the [project page](https://sonarcloud.io/project/overview?id=Ishaan2053_night-audit) |

## Rules for the recording

- Say that the commits are replayed. The README promises it.
- The drill without `--repo` uses a fake GitHub, SonarQube and Tirion. Say so, or record it with `--repo`.
- `nightaudit drill --hostile` (about 15 s) fits after the pull-the-plug drill: each row is a fake Tirion
  that cheats once, and each is parked without a pull request. Say that Tirion, GitHub, SonarQube and the
  test tools are fakes there; the guardrails and git are real.
- Show a suspected bug only if a run really found one. Otherwise say what would happen and leave it out.
- CI and SonarQube take minutes. Cut the waiting, and show that it was cut.
- No secrets on screen: no `env`, no `~/.nightaudit.env`, no Slack webhook settings.

## Before recording

`5cd9e67` can be replayed only once on the ufo fork. See "After the acceptance run" in
[ACCEPTANCE.md](ACCEPTANCE.md) for recording that part live.
