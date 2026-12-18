# Submission

Deadline: **Wednesday 23 December 2026, 11:59 PM IST**, on the WeMakeDevs project page. If one point of
the checklist is missing, the entry is not judged.

State on 2026-12-17. A box is ticked only when the point is done, not when it is planned.

## Qualification checklist

- [x] **Public GitHub repository**: https://github.com/Ishaan2053/night-audit. The README explains the
      agents and how to run them.
- [x] **Built with Tirion as the main tool**: one Tirion session per ticket in [BUILD_LOG.md](BUILD_LOG.md);
      [EVIDENCE.md](EVIDENCE.md) shows from GitHub's data each pull request's checks and what the quality gate stopped.
- [ ] **Every other AI tool is listed** in the README, section "AI tools used". Check this last, when
      nothing is added any more.
- [x] **Agents run on Omega**: `src/pipeline/workflow.ts` is the workflow, `src/tirion/process.ts` starts
      Tirion as an Omega subagent.
- [ ] **SonarQube Cloud project with a passed quality gate on `main`**. It was passed on 2026-12-17.
      Check it again after the last merge. The README links to the organization's project list, and
      [DEMO.md](DEMO.md) to the project itself.
- [ ] **Run log of at least 6 hours unattended**. Not done yet: ticket T20. Answering an agent's question
      counts as touching it.
- [ ] **Demo video, 3 minutes or less**: Tirion building with SonarQube checks, the agents working, the
      pull-the-plug test. Outline in [DEMO.md](DEMO.md).
- [ ] **Submitted** on the WeMakeDevs project page.

## To do before the official run

- [ ] Read the open points in [ACCEPTANCE.md](ACCEPTANCE.md).
- [ ] The ufo fork has only the release commit `f06c800` left to replay. T38 adds a script that sets its `main`
      back to July 2024, which gives 53 commits. Run it as T55 says.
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
