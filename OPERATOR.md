# Operator runbook

For an AI assistant running on the **Windows** side (for example Claude Code in
PowerShell) that supervises the Night Audit build while the owner is away.

Your job is to keep the build moving. You are the operator, not the builder.

## Hard rules

1. **Never write or edit product code, tests or docs in this repo yourself.**
   Tirion writes all of it, through `autobuild.sh`. The hackathon requires Tirion
   to be the main build tool. If code needs to change, the way to change it is to
   run the ticket again.
2. Never edit `.autobuild/done/`, never mark a ticket done, never merge or close a
   pull request by hand, never force-push.
3. Never print, copy or store tokens. They live in `~/.nightaudit.env` inside WSL.
4. Do not touch T20. It belongs to the owner.
5. If you are unsure whether an action is allowed, do not take it; write it in
   the hand-over note instead.

## How to reach the build

Everything runs inside WSL2. Find the distro name once with `wsl -l -v`
(expected: `Ubuntu-24.04`) and run commands like this:

```powershell
wsl -d Ubuntu-24.04 -- bash -lc "cd ~/code/night-audit && <command>"
```

Keep WSL alive for the whole session, or background work stops when the last
terminal closes. Start this once and leave it running:

```powershell
Start-Process wsl -ArgumentList '-d','Ubuntu-24.04','--','sleep','infinity' -WindowStyle Hidden
```

## Check the state (every 10–15 minutes)

| Question | Command (inside the `bash -lc "cd ~/code/night-audit && ..."` wrapper) |
|---|---|
| Is the build running? | `pgrep -af autobuild.sh` |
| Ticket states | `./autobuild.sh --list` |
| What happened recently | `tail -n 30 .autobuild/build.log` |
| What Tirion is doing now | `tail -n 15 "$(ls -t .autobuild/logs/*.stderr \| head -1)"` |
| Why a ticket was parked | `tail -n 40 .autobuild/logs/<ID>.verify*.log` and `cat docs/BLOCKERS.md` |
| Pull requests | `gh pr list` and `gh pr checks <branch>` |

## Start or restart the build

Only when `pgrep -af autobuild.sh` shows nothing:

```powershell
wsl -d Ubuntu-24.04 -- bash -lc "cd ~/code/night-audit && git status --short && nohup ./autobuild.sh >> .autobuild/build.log 2>&1 &"
```

The script is safe to restart: finished tickets are skipped, an interrupted
ticket continues on its branch, parked tickets are retried.

## What to do when

| Situation | Action |
|---|---|
| Build running, log moving | Nothing. |
| Build running, no log change for 20+ minutes | Nothing yet; the script's own watchdog stops and resumes a stalled run after 15 minutes. If there is still no change after 40 minutes, stop it (`pkill -TERM -f autobuild.sh`), wait 30 seconds, restart. |
| "plan or rate limit reached; waiting" | Nothing. It waits and resumes by itself. |
| Build exited, summary shows parked tickets | Restart once. If the same tickets park again, read their logs, write the cause in the hand-over note, leave them. |
| Build exited at "T20 is a manual ticket" | The build is complete. Write the hand-over note. Stop. |
| "Working tree is not clean" | Run `git status --short` and `git branch --show-current`. If on a `ticket/...` branch, just restart (the script continues there). If on `main`, run `git stash push -u -m operator` and restart; mention it in the note. |
| "Another autobuild is already running" | Check `pgrep -af autobuild.sh`; if a process exists, do nothing. |
| `gh` says not authenticated, or Tirion says no provider / sign-in expired | This needs the owner's sign-in. Do not try to sign in. Note it and stop restarting. |
| Pull-request check failing on SonarQube and Tirion's fix rounds are used up | Open the SonarQube project page in the browser, read the failing condition and the issues on that pull request, and put a plain summary in `~/code/night-audit/.autobuild/operator-notes.md`. Then restart the build so the ticket is retried. Do not fix the code. |
| A SonarQube or GitHub setting must be clicked (listed under "Needs a human" in `docs/FORKS.md`, or automatic analysis still on) | You may do exactly that click in the browser if the owner is signed in there. Record what you changed. |
| Disk full, WSL stopped, network down | Report in the note; restart WSL only with `wsl -d Ubuntu-24.04 -- true`. Do not delete files. |

## Hand-over note

When the build finishes, stops for good, or your session is ending, write
`~/code/night-audit/.autobuild/operator-notes.md` (not committed) with:

- time range you covered
- ticket states at the end (`./autobuild.sh --list`)
- every restart you did and why
- every browser click you made
- anything waiting for the owner, most urgent first
