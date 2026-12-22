# Submission

Deadline: **Wednesday 23 December 2026, 11:59 PM IST**, on the WeMakeDevs project page. If one point of
the checklist is missing, the entry is not judged.

State on 2026-12-22, after the SonarQube scene and T108. A box is ticked only when the point is done and a file or a recorded result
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
- [x] **SonarQube Cloud project with a passed quality gate on `main`**: passed on 2026-12-22 after T108.
      Check it again after the last merge. The
      README links to the organization's project list, and [DEMO.md](DEMO.md) to the project itself.
- [x] **Run log of at least 6 hours unattended**: [reports/runlog-2026-12-20.md](../reports/runlog-2026-12-20.md),
      8 h 0 min on the ufo fork on the night of 2026-12-21, no restart, no gap, nobody at the machine
      ([ACCEPTANCE.md](ACCEPTANCE.md), "Official run (T20)").
- [ ] **Demo video, 3 minutes or less**: Tirion building with SonarQube checks, the agents working, the
      pull-the-plug test. Outline in [DEMO.md](DEMO.md).
- [ ] **Submitted** on the WeMakeDevs project page.

## Done before the official run

The ufo fork was reset, `doctor --probe --hours 8` had no FAIL, sleep was off on mains power, and the run was
started from a normal terminal with `run --hours 8` and a replay of 53 commits. `nightaudit demo` passed as a
live check ([ACCEPTANCE.md](ACCEPTANCE.md), check (d)). Future AGI access is behind an early-access waitlist, so no
run is traced there.

## What to hand in

| Field | Value |
|---|---|
| Repository | https://github.com/Ishaan2053/night-audit |
| SonarQube project | https://sonarcloud.io/project/overview?id=Ishaan2053_night-audit |
| Run log | https://github.com/Ishaan2053/night-audit/blob/main/reports/runlog-2026-12-20.md |
| Morning report | https://github.com/Ishaan2053/night-audit/blob/main/reports/2026-12-20.md, with its card `reports/2026-12-20.png` |
| SonarQube issues fixed in a live run | https://github.com/Ishaan2053/pathe/pull/13, 2 issues closed by SonarQube ([ACCEPTANCE.md](ACCEPTANCE.md), "SonarQube scene on pathe") |
| Video | link, checked in a private browser window |
