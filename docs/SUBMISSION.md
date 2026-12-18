# Submission

Deadline: **Wednesday 23 December 2026, 11:59 PM IST**, on the WeMakeDevs project page. If one point of
the checklist is missing, the entry is not judged.

State on 2026-12-18, after T77. A box is ticked only when the point is done and a file or a recorded result
shows it, not when it is planned.

## Qualification checklist

- [x] **Public GitHub repository**: https://github.com/Ishaan2053/night-audit. The README explains the
      agents and how to run them.
- [x] **Built with Tirion as the main tool**: one Tirion session per ticket in [BUILD_LOG.md](BUILD_LOG.md);
      [EVIDENCE.md](EVIDENCE.md) shows from GitHub's data each pull request's checks and what the quality gate stopped.
- [ ] **Every other AI tool is listed** in the README, section "AI tools used": Tirion, Omega, Claude at run
      time, and Claude Code as operator. Check this last, when nothing is added any more.
- [x] **Agents run on Omega**: `src/pipeline/workflow.ts` is the workflow, `src/tirion/process.ts` starts
      Tirion as an Omega subagent, `src/agents/run-agent.ts` runs the agents that can ask Claude. A real agent
      call through Omega passed on 2026-12-18 ([ACCEPTANCE.md](ACCEPTANCE.md), first rehearsal).
- [x] **SonarQube Cloud project with a passed quality gate on `main`**: passed when
      [EVIDENCE.md](EVIDENCE.md) was made (2026-12-18 13:53 UTC). Check it again after the last merge. The
      README links to the organization's project list, and [DEMO.md](DEMO.md) to the project itself.
- [ ] **Run log of at least 6 hours unattended**. Not done yet: ticket T20. The longest recorded run is the
      two-hour rehearsal on ufo ([ACCEPTANCE.md](ACCEPTANCE.md)). Answering an agent's question counts as
      touching it.
- [ ] **Demo video, 3 minutes or less**: Tirion building with SonarQube checks, the agents working, the
      pull-the-plug test. Outline in [DEMO.md](DEMO.md).
- [ ] **Submitted** on the WeMakeDevs project page.

## To do before the official run

- [ ] Read the open points in [ACCEPTANCE.md](ACCEPTANCE.md). `nightaudit demo` (check (d)) has not been run
      as a live test yet.
- [x] Reset script for the forks: `scripts/reset-forks.sh` set both `main`s back on 2026-12-18
      ([FORKS.md](FORKS.md)).
- [ ] The first rehearsal replayed 30 commits onto ufo. Reset ufo again with
      `scripts/reset-forks.sh --yes --only ufo`, with no `run` or `replay` active ([FORKS.md](FORKS.md)).
- [ ] Run `nightaudit doctor --probe --hours 7` in the ufo clone: no FAIL, and enough replay supply.
- [ ] Set `FI_API_KEY` and `FI_SECRET_KEY` in `~/.nightaudit.env` if the run should be traced in Future AGI;
      the keys did not exist at the first rehearsal.
- [ ] Switch off sleep in Windows and keep WSL alive. A gap shows up in the run log.
- [ ] Start the run from a normal terminal, not from inside a Tirion session: its sandbox makes `pnpm` and
      `pip` fail.
- [ ] Start the run with `run --hours 7` or with `schedule install`, not both. The schedule has not had a
      real night under cron yet.

## What to hand in

| Field | Value |
|---|---|
| Repository | https://github.com/Ishaan2053/night-audit |
| SonarQube project | the project page linked in [DEMO.md](DEMO.md) |
| Run log | `reports/runlog-<date>.md` of the official run, which the run commits to the fork |
| Morning report | `reports/<date>.md` on the fork; a picture of the HTML card |
| Video | link, checked in a private browser window |
