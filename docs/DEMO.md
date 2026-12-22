# Demo video

Three minutes or less. The outline is that of `PLAN.md` section 11. Every command below exists in
`src/cli/parser.ts` or `scripts/`; every result named has a record in [ACCEPTANCE.md](ACCEPTANCE.md).

| Time | Show | Say | Have ready |
|---|---|---|---|
| 0:00 | Title, then the first screen of the README | The problem in one sentence, then: "Your agents ship all day. This checks their work all night." Six stages; four agents can ask Claude for advice, fixed code decides | |
| 0:20 | Tirion building a ticket headless; its pull request with the SonarQube check | Tirion built this, one ticket at a time, and the gate had to pass each time | `.autobuild/build.log`, a merged pull request of this repository, [BUILD_LOG.md](BUILD_LOG.md), [EVIDENCE.md](EVIDENCE.md) (section "Stopped by the quality gate") |
| 0:45 | The official run on the ufo fork: upstream commit `5cd9e67` (`fix(withoutBase): collapse leading slashes`), replayed as `03affa9`; the surviving mutant at `src/utils.ts:333`; Tirion's test in [ufo#6](https://github.com/Ishaan2053/ufo/pull/6) with CI, the quality gate and the reviewer agent's approval; the merge | Every test passed, and still nobody would have noticed this change. Now a test does. **The commit is real upstream history, replayed onto our fork.** | [ACCEPTANCE.md](ACCEPTANCE.md), "Official run (T20)": links and numbers. A recording of the finished run |
| 1:25 | The pathe run: SonarQube's issue `typescript:S8786` in `src/_path.ts`, Tirion's fix in [pathe#13](https://github.com/Ishaan2053/pathe/pull/13) with CI and the gate, then both issues Closed (Fixed) in SonarQube | SonarQube found it, Tirion fixed it, SonarQube confirmed it. This run was also killed with `kill -9` during the fix, and a script restarted it | the pull request, the [closed issues](https://sonarcloud.io/project/issues?id=ishaan2053_pathe&rules=typescript%3AS8786&issueStatuses=FIXED), the run log |
| 1:45 | `scripts/pull-the-plug.sh`: the kill, the restart, the PASS table | `kill -9` in the middle of a repair. It continues, and there is one pull request, not two. **GitHub, SonarQube, Tirion and the test tools are fakes here; git, Omega, the ledger and the kill are real** | a terminal with a large font |
| 2:05 | `nightaudit drill --hostile`, the PASS table only | A fake Tirion cheats once per row; each is parked without a pull request. Same fakes as above | the run finished before recording; cut the wait |
| 2:20 | Morning report of the official run: the card, the Markdown on GitHub with its **Merged** list and Omega line, the Slack message | 54 commits audited overnight, 5 test pull requests merged, nothing needs a person | [reports/2026-12-20.md](../reports/2026-12-20.md), [the card](../reports/2026-12-20.png), the Slack message of the night |
| 2:45 | Run log, then the SonarQube project page | 8 hours without a hand on the keyboard: no restart, no gap. The gate is green | [reports/runlog-2026-12-20.md](../reports/runlog-2026-12-20.md), the [project page](https://sonarcloud.io/project/overview?id=Ishaan2053_night-audit) |

Optional, if time allows: `npx github:Ishaan2053/night-audit demo` in an empty folder (54 s the first time,
26 s after that). Say that Tirion's answers, GitHub and SonarQube are canned there.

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

- The official run (night of Monday 2026-12-21, 8 h on ufo) is the source of every result shown: its report
  and run log are in [`reports/`](../reports/), its pull requests #2 to #6 are merged on the ufo fork. Do not
  reset the ufo fork before recording; a reset closes nothing that is merged, but it moves `main`.
- The SonarQube scene comes from another run than the official one: 2 hours on pathe, Dec 22
  ([ACCEPTANCE.md](ACCEPTANCE.md), "SonarQube scene on pathe"). Say so. A script killed and restarted that run.
  Show pathe#13 and the closed issues in SonarQube. The page lists 4 fixed issues: the 2 of 13:49 IST are Tirion's, the
  2 of 12:34 were closed by the reset of the fork. Do not show pathe#14 as a found bug: it is a false alarm. Do not
  show that run's report line on SonarQube: it says 0 confirmed, because it asked too early.
- Future AGI is left out: access is behind a waitlist.
- Run `scripts/pull-the-plug.sh` and `nightaudit drill --hostile` once before recording. Both need no account.
- Close every terminal and browser tab that shows a token or the Slack webhook.
