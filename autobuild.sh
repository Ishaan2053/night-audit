#!/usr/bin/env bash
# autobuild.sh — builds Night Audit one ticket at a time with Tirion (headless).
#
# For each agent ticket in TICKETS.md it:
#   1. creates a branch            ticket/t05-config-and-nightaudit-init
#   2. runs Tirion headless        tirion --prompt @<file> --mode build --format result-json ...
#   3. runs the ticket's Verify command; on failure hands the output back to Tirion
#   4. commits, pushes, opens a PR, waits for CI + SonarQube checks, squash-merges
#      (or merges locally when there is no GitHub remote / gh)
#   5. records the ticket as done, so a re-run continues where it stopped
# Built to run unattended:
#   - a ticket that cannot be finished is parked (its branch is kept) and the
#     build carries on with tickets that do not depend on it; parked tickets get
#     a second attempt in a later pass
#   - plan or rate limits are waited out; stalled runs are stopped and resumed
#   - tickets with a "Needs:" line wait until those tickets are done
# Manual tickets stop the script until you mark them:  ./autobuild.sh --done T20
#
# Usage:
#   ./autobuild.sh                 run every pending ticket in order
#   ./autobuild.sh --list          show tickets and their state
#   ./autobuild.sh --only T07      run a single ticket
#   ./autobuild.sh --from T09      start at a ticket (earlier ones are left as they are)
#   ./autobuild.sh --done T02      mark a ticket done (manual tickets)
#   ./autobuild.sh --reset T07     forget a ticket's done/session state
#   ./autobuild.sh --dry-run       print what would run; change nothing
#
# Settings (environment variables):
#   TIRION_BIN                 tirion executable                    [tirion]
#   AUTOBUILD_MODEL            model that Tirion builds with; "" for Tirion's saved setting  [claude-opus-5-6]
#   AUTOBUILD_TICKETS          tickets file                         [TICKETS.md]
#   AUTOBUILD_MAIN             main branch                          [main]
#   AUTOBUILD_TIMEOUT          seconds per Tirion run               [2700]
#   AUTOBUILD_MAX_FIX          fix rounds per ticket                [3]
#   AUTOBUILD_PR               auto | 1 | 0  (PR flow through gh)   [auto]
#   AUTOBUILD_PERMISSION_MODE  allow-and-record | fail-on-ask | auto-approve-ask  [allow-and-record]
#   AUTOBUILD_ALLOW_NETWORK    hosts for --allow-network, "all", or "" to omit
#   AUTOBUILD_TIRION_ARGS      extra Tirion flags, space separated
#   AUTOBUILD_CHECKS_TIMEOUT   seconds to wait for PR checks        [1800]
#   AUTOBUILD_CHECKS_GRACE     seconds to wait for checks to appear [90]
#   AUTOBUILD_POLL             seconds between check polls          [20]
#   AUTOBUILD_BACKOFF          base seconds for retry backoff       [30]
#   AUTOBUILD_STALL            seconds without Tirion activity before the run is
#                              stopped and resumed; 0 turns the watchdog off  [900]
#   AUTOBUILD_MAX_STALLS       stall recoveries per Tirion step      [2]
#   AUTOBUILD_HEARTBEAT        seconds between progress lines        [60]
#   AUTOBUILD_PASSES           passes over the ticket list (retries of parked tickets)  [3]
#   AUTOBUILD_LIMIT_WAIT       seconds to wait when a plan/rate limit is hit  [1200]
#   AUTOBUILD_LIMIT_RETRIES    limit waits per Tirion step            [24]
#   AUTOBUILD_ENV_FILE         file with exported secrets, loaded at start  [~/.nightaudit.env]

set -Eeuo pipefail

TIRION_BIN="${TIRION_BIN:-tirion}"
MODEL="${AUTOBUILD_MODEL-claude-opus-5-6}"
TICKETS_FILE="${AUTOBUILD_TICKETS:-TICKETS.md}"
MAIN="${AUTOBUILD_MAIN:-main}"
TIMEOUT="${AUTOBUILD_TIMEOUT:-2700}"
MAX_FIX="${AUTOBUILD_MAX_FIX:-3}"
PR_MODE="${AUTOBUILD_PR:-auto}"
PERMISSION="${AUTOBUILD_PERMISSION_MODE:-allow-and-record}"
ALLOW_NET="${AUTOBUILD_ALLOW_NETWORK-github.com,api.github.com,sonarcloud.io,registry.npmjs.org,pypi.org,files.pythonhosted.org}"
CHECKS_TIMEOUT="${AUTOBUILD_CHECKS_TIMEOUT:-1800}"
CHECKS_GRACE="${AUTOBUILD_CHECKS_GRACE:-90}"
POLL="${AUTOBUILD_POLL:-20}"
BACKOFF="${AUTOBUILD_BACKOFF:-30}"
STALL="${AUTOBUILD_STALL:-900}"
MAX_STALLS="${AUTOBUILD_MAX_STALLS:-2}"
HEARTBEAT="${AUTOBUILD_HEARTBEAT:-60}"
WATCH_POLL="${AUTOBUILD_WATCH_POLL:-5}"
PASSES="${AUTOBUILD_PASSES:-3}"
LIMIT_WAIT="${AUTOBUILD_LIMIT_WAIT:-1200}"
LIMIT_RETRIES="${AUTOBUILD_LIMIT_RETRIES:-24}"
ENV_FILE="${AUTOBUILD_ENV_FILE:-$HOME/.nightaudit.env}"
if [[ -f "$ENV_FILE" ]]; then set -a; # shellcheck disable=SC1090
  . "$ENV_FILE"; set +a; fi
CHILD=""
read -r -a EXTRA_ARGS <<<"${AUTOBUILD_TIRION_ARGS:-}"

STATE=".autobuild"
LOGS="$STATE/logs"
DRY=0
ONLY=""
FROM=""
SID=""
RUNS=0

say()  { printf '\033[1m[autobuild]\033[0m %s\n' "$*"; }
warn() { printf '\033[33m[autobuild] %s\033[0m\n' "$*" >&2; }
die()  { printf '\033[31m[autobuild] %s\033[0m\n' "$*" >&2; exit 1; }
trap 'warn "stopped at line $LINENO (exit $?). Re-run to continue."' ERR
trap 'stop_child; warn "interrupted. Re-run to continue the same ticket."; exit 130' INT TERM

# ---------------------------------------------------------------- tickets ----

ticket_ids()   { grep -E '^## T[0-9]+ ' "$TICKETS_FILE" | awk '{print $2}'; }
ticket_title() { grep -E "^## $1 " "$TICKETS_FILE" | head -1 | sed -E "s/^## $1 [^[:alnum:]]*//"; }
ticket_body()  { awk -v id="$1" '
  /^## T[0-9]+ / { on = ($2 == id) }
  on { print }' "$TICKETS_FILE"; }
ticket_kind()  { ticket_body "$1" | sed -n 's/^Kind:[[:space:]]*//p' | head -1; }
ticket_verify(){ ticket_body "$1" | sed -n 's/^Verify:[[:space:]]*`\(.*\)`[[:space:]]*$/\1/p' | head -1; }
ticket_slug()  { printf '%s-%s' "$1" "$(ticket_title "$1")" | tr '[:upper:]' '[:lower:]' \
                 | sed -E 's/[^a-z0-9]+/-/g; s/^-+|-+$//g' | cut -c1-48 | sed -E 's/-+$//'; }
ticket_needs() { ticket_body "$1" | sed -n 's/^Needs:[[:space:]]*//p' | head -1 | tr ',' ' '; }
is_done()      { [[ -f "$STATE/done/$1" ]]; }
is_parked()    { [[ -f "$STATE/failed/$1" ]]; }
unmet_needs()  { local n out=""; for n in $(ticket_needs "$1"); do is_done "$n" || out+="$n "; done; printf '%s' "${out% }"; }
mark_done()    { mkdir -p "$STATE/done"; date -u +%FT%TZ >"$STATE/done/$1"; }

list_tickets() {
  local id
  for id in $(ticket_ids); do
    printf '%-4s %-7s %-8s %s\n' "$id" "$(ticket_kind "$id")" \
      "$(if is_done "$id"; then echo done; elif is_parked "$id"; then echo parked; else echo pending; fi)" "$(ticket_title "$id")"
  done
}

# ------------------------------------------------------------------ tirion ----

# run_tirion <id> <label> <prompt-file>   -> exit code of Tirion; updates SID
run_tirion() {
  local id="$1" label="$2" prompt="$3" out err rc
  RUNS=$((RUNS + 1))
  out="$LOGS/$id.$label.json"; err="$LOGS/$id.$label.stderr"
  local args=(--prompt "@$prompt" --mode build --format result-json
              --timeout "$TIMEOUT" --prompt-permission-mode "$PERMISSION")
  [[ -n "$MODEL" ]] && args+=(--build-base-model "$MODEL")
  [[ -n "$SID" ]] && args+=(--resume "$SID")
  if [[ "$ALLOW_NET" == "all" ]]; then args+=(--allow-network)
  elif [[ -n "$ALLOW_NET" ]]; then args+=("--allow-network=$ALLOW_NET"); fi
  args+=("${EXTRA_ARGS[@]}")

  if (( DRY )); then say "would run: $TIRION_BIN ${args[*]}"; return 0; fi
  say "$id · Tirion run '$label' (timeout ${TIMEOUT}s) — log: $err"
  : >"$err"
  "$TIRION_BIN" "${args[@]}" >"$out" 2>"$err" &
  CHILD=$!
  local started=$SECONDS last_size=-1 last_change=$SECONDS beat=$((SECONDS + HEARTBEAT)) size sid="" stopped=""
  while kill -0 "$CHILD" 2>/dev/null; do
    sleep "$WATCH_POLL"
    size="$(stat -c %s "$err" 2>/dev/null || echo 0)"
    if (( size != last_size )); then last_size=$size; last_change=$SECONDS; fi
    # Tirion prints the session id on stderr at startup; keep it so a stopped run can be resumed.
    if [[ -z "$sid" ]]; then
      sid="$(grep -ao 'sess_[A-Za-z0-9_-]*' "$err" 2>/dev/null | head -1 || true)"
      if [[ -n "$sid" ]]; then SID="$sid"; printf '%s' "$SID" >"$STATE/session/$id"; fi
    fi
    if (( STALL > 0 && SECONDS - last_change >= STALL )); then stopped="stall"
    elif (( SECONDS - started >= TIMEOUT + 300 )); then stopped="overtime"; fi
    if [[ -n "$stopped" ]]; then
      warn "$id · no Tirion activity for $((SECONDS - last_change))s ($stopped); stopping this run"
      stop_child; break
    fi
    if (( SECONDS >= beat )); then
      beat=$((SECONDS + HEARTBEAT))
      say "$id · $(( (SECONDS - started) / 60 ))m elapsed · last activity $((SECONDS - last_change))s ago · $(tail -n 1 "$err" 2>/dev/null | cut -c1-90)"
    fi
  done
  rc=0; wait "$CHILD" 2>/dev/null || rc=$?
  CHILD=""
  [[ "$stopped" == "stall" ]] && rc=124
  [[ "$stopped" == "overtime" ]] && rc=143

  sid="$(jq -r '.session_id // empty' "$out" 2>/dev/null || true)"
  if [[ -n "$sid" ]]; then SID="$sid"; printf '%s' "$SID" >"$STATE/session/$id"; fi
  say "$id · Tirion exit $rc, outcome: $(jq -r '(.outcome.status // .outcome // "unknown") | tostring' "$out" 2>/dev/null || echo unreadable)"
  return "$rc"
}

stop_child() {  # stop the running Tirion and anything it started
  [[ -n "$CHILD" ]] || return 0
  pkill -TERM -P "$CHILD" 2>/dev/null || true
  kill -TERM "$CHILD" 2>/dev/null || true
  local n=0
  while kill -0 "$CHILD" 2>/dev/null && (( n < 15 )); do sleep 1; n=$((n + 1)); done
  pkill -KILL -P "$CHILD" 2>/dev/null || true
  kill -KILL "$CHILD" 2>/dev/null || true
}

# hit_limit <stderr-file> <json-file>  -> true when the run ended on a plan or rate limit
hit_limit() {
  local text
  text="$(tail -n 6 "$1" 2>/dev/null || true; jq -r '[.outcome, .exit_classification, .error] | tostring' "$2" 2>/dev/null || true)"
  grep -Eqi 'usage limit|rate.?limit|quota|too many requests|limit reached|resets? (at|in)|overloaded|(^|[^0-9])429([^0-9]|$)' <<<"$text"
}

# tirion_with_retry <id> <label> <prompt-file>
#   plan or rate limit              -> wait LIMIT_WAIT and resume, up to LIMIT_RETRIES times
#   75  (provider connection lost)  -> retry with backoff, up to 3 times
#   143 (timeout)                   -> one more run that continues the session
#   124 (stalled, stopped by the watchdog) -> resume the session with a nudge, up to MAX_STALLS
#   3   (unknown session)           -> start a fresh session
#   2 / other                       -> stop this ticket; it is a script or setup problem
#   0/1 -> return; the Verify command decides whether the ticket is finished
tirion_with_retry() {
  local id="$1" label="$2" prompt="$3" rc try=0 conn=0 resumed=0 stalls=0 limits=0 fresh=0
  while :; do
    rc=0; run_tirion "$id" "$label.$try" "$prompt" || rc=$?
    if (( rc == 1 || rc == 75 )) && hit_limit "$LOGS/$id.$label.$try.stderr" "$LOGS/$id.$label.$try.json"; then
      limits=$((limits + 1)); try=$((try + 1))
      (( limits > LIMIT_RETRIES )) && die "$id: still limited after $LIMIT_RETRIES waits."
      warn "$id: plan or rate limit reached; waiting ${LIMIT_WAIT}s ($limits/$LIMIT_RETRIES)"
      sleep "$LIMIT_WAIT"; continue
    fi
    case "$rc" in
      0|1) return 0 ;;
      75)  conn=$((conn + 1)); try=$((try + 1))
           (( conn > 3 )) && die "$id: provider connection kept failing. See $LOGS/$id.$label.*.stderr"
           warn "$id: provider connection lost; retry $conn/3 in $((BACKOFF * conn))s"
           sleep $((BACKOFF * conn)) ;;
      143) (( resumed )) && { warn "$id: timed out twice; continuing to verification"; return 0; }
           resumed=1; try=$((try + 1))
           printf 'You ran out of time. Continue the same ticket where you stopped and finish it.\n' >"$STATE/prompts/$id.continue.md"
           prompt="$PWD/$STATE/prompts/$id.continue.md" ;;
      124) stalls=$((stalls + 1)); try=$((try + 1))
           (( stalls > MAX_STALLS )) && { warn "$id: stalled $stalls times; continuing to verification"; return 0; }
           warn "$id: resuming the session after a stall ($stalls/$MAX_STALLS)"
           { printf 'Your previous run produced no activity for %s seconds and was stopped.\n' "$STALL"
             printf 'A command or background task you were waiting on probably hung. Do not wait on it again.\n'
             printf 'Check what is already done, run long commands in the foreground with a timeout,\n'
             printf 'and finish the same ticket.\n\n--- ORIGINAL INSTRUCTIONS ---\n'
             cat "$STATE/prompts/$id.md" 2>/dev/null || true
           } >"$STATE/prompts/$id.stall.md"
           prompt="$PWD/$STATE/prompts/$id.stall.md" ;;
      3)   fresh=$((fresh + 1)); try=$((try + 1))
           (( fresh > 2 )) && die "$id: Tirion keeps rejecting the run (exit 3)."
           warn "$id: saved session is unknown to Tirion; starting a fresh session"
           SID=""; rm -f "$STATE/session/$id" ;;
      *)   die "$id: Tirion exited $rc. See $LOGS/$id.$label.$try.stderr" ;;
    esac
  done
}

write_ticket_prompt() {
  local id="$1" verify="$2" file
  file="$STATE/prompts/$id.md"
  {
    cat <<EOF
You are building the Night Audit project in this repository.
Read AGENTS.md and PLAN.md first, then implement exactly the ticket below.

Rules for this run:
- Implement only this ticket. Do not start later tickets.
- Do not commit, push, switch branches or open pull requests; the build script does that.
- Do not ask questions. If you are blocked, append the blocker to docs/BLOCKERS.md and stop.
- When the work is done, run this command and fix whatever fails:  $verify

EOF
    if is_parked "$id"; then cat <<EOF

An earlier attempt at this ticket did not pass. Its work is already on this branch.
Review what is there, find why it failed (see docs/BLOCKERS.md), and finish the ticket.
EOF
    fi
    printf '\n--- TICKET ---\n'
    ticket_body "$id"
  } >"$file"
  printf '%s' "$PWD/$file"
}

write_fix_prompt() {
  local id="$1" round="$2" what="$3" logfile="$4" file
  file="$STATE/prompts/$id.fix-$round.md"
  {
    printf 'Ticket %s is not finished: %s failed.\n' "$id" "$what"
    printf 'Fix the cause in the code. Do not weaken, skip or delete tests to get a pass.\n'
    printf 'If a SonarQube quality gate or analysis check failed, read the issues for this\n'
    printf 'pull request from SonarQube and fix them.\n\n--- OUTPUT (last 200 lines) ---\n'
    tail -n 200 "$logfile"
  } >"$file"
  printf '%s' "$PWD/$file"
}

run_verify() {  # run_verify <id> <cmd> <label>
  local id="$1" cmd="$2" log="$LOGS/$1.$3.log"
  if (( DRY )); then say "would verify: $cmd"; return 0; fi
  say "$id · verify: $cmd"
  if bash -c "$cmd" >"$log" 2>&1; then say "$id · verify passed"; return 0; fi
  warn "$id · verify failed — $log"; return 1
}

# --------------------------------------------------------------------- git ----

pr_enabled() {
  case "$PR_MODE" in
    1) return 0 ;; 0) return 1 ;;
    *) git remote get-url origin >/dev/null 2>&1 && command -v gh >/dev/null 2>&1 \
         && gh auth status >/dev/null 2>&1 ;;
  esac
}

commit_work() {  # commit_work <id> <title>
  local id="$1" title="$2"
  mkdir -p docs
  [[ -f docs/BUILD_LOG.md ]] || printf '# Build log\n\nEvery ticket below was implemented by Tirion, run headless by `autobuild.sh`.\n\n| Ticket | Title | Finished (UTC) | Tirion session | Tirion runs |\n|---|---|---|---|---|\n' >docs/BUILD_LOG.md
  grep -q "^| $id |" docs/BUILD_LOG.md || \
    printf '| %s | %s | %s | %s | %s |\n' "$id" "$title" "$(date -u +'%F %T')" "${SID:-n/a}" "$RUNS" >>docs/BUILD_LOG.md
  git add -A
  if ! git diff --cached --quiet; then
    git commit -q -m "$id: $title" -m "Implemented by Tirion (headless) via autobuild.sh. Session: ${SID:-n/a}"
  fi
}

wait_checks() {  # 0 = green or no CI configured, 1 = failed, 2 = timed out
  local branch="$1" out rc start=$SECONDS
  while (( SECONDS - start < CHECKS_TIMEOUT )); do
    rc=0; out="$(gh pr checks "$branch" 2>&1)" || rc=$?
    if grep -qi 'no checks reported' <<<"$out"; then
      (( SECONDS - start >= CHECKS_GRACE )) && { warn "no checks reported for $branch; continuing"; return 0; }
    elif (( rc == 0 )); then return 0
    elif (( rc != 8 )); then printf '%s\n' "$out" >"$LOGS/checks.$$.txt"; return 1
    fi
    sleep "$POLL"
  done
  return 2
}

failed_checks_log() {  # writes failing check summary + failed job logs to a file, prints its path
  local id="$1" branch="$2" round="$3" file="$LOGS/$1.checks$3.log" run
  { gh pr checks "$branch" 2>&1 || true
    run="$(gh run list --branch "$branch" --limit 1 --json databaseId -q '.[0].databaseId' 2>/dev/null || true)"
    [[ -n "$run" ]] && { echo "--- failed job log ---"; gh run view "$run" --log-failed 2>&1 | tail -n 150 || true; }
  } >"$file"
  printf '%s' "$file"
}

finish_with_pr() {  # finish_with_pr <id> <title> <branch> <verify>
  local id="$1" title="$2" branch="$3" verify="$4" round=0 rc
  git push -q --force-with-lease -u origin "$branch"  # always a ticket/ branch, never main
  if ! gh pr view "$branch" --json number >/dev/null 2>&1; then
    gh pr create --base "$MAIN" --head "$branch" --title "$id: $title" \
      --body "Ticket $id from TICKETS.md. Implemented by Tirion (headless) via autobuild.sh." >/dev/null
  fi
  while :; do
    say "$id · waiting for PR checks (CI + SonarQube)"
    rc=0; wait_checks "$branch" || rc=$?
    (( rc == 0 )) && break
    (( rc == 2 )) && die "$id: PR checks did not finish within ${CHECKS_TIMEOUT}s. Re-run to continue."
    round=$((round + 1))
    (( round > MAX_FIX )) && die "$id: PR checks still failing after $MAX_FIX fix rounds. Branch $branch is left for you."
    tirion_with_retry "$id" "checkfix$round" "$(write_fix_prompt "$id" "c$round" "a pull request check" "$(failed_checks_log "$id" "$branch" "$round")")"
    run_verify "$id" "$verify" "verify-checkfix$round" || true
    commit_work "$id" "$title"
    git push -q origin "$branch"
  done
  gh pr merge "$branch" --squash --delete-branch >/dev/null
  git checkout -q "$MAIN"
  # the pull failed once with "Cannot fast-forward to multiple branches" after a good merge (T53)
  git pull -q --ff-only origin "$MAIN" || { sleep 5; git fetch -q origin "$MAIN" && git merge -q --ff-only "origin/$MAIN"; }
  git branch -D "$branch" >/dev/null 2>&1 || true
}

finish_locally() {  # finish_locally <id> <title> <branch>
  local id="$1" title="$2" branch="$3"
  git checkout -q "$MAIN"
  git merge -q --squash "$branch" >/dev/null 2>&1
  git commit -q -m "$id: $title" -m "Implemented by Tirion (headless) via autobuild.sh. Session: ${SID:-n/a}"
  git branch -D "$branch" >/dev/null
}

# ------------------------------------------------------------------ ticket ----

run_ticket() {
  local id="$1" title kind verify branch round=0 prompt
  title="$(ticket_title "$id")"; kind="$(ticket_kind "$id")"
  SID=""; RUNS=0

  if [[ "$kind" == "manual" ]]; then
    printf '\n'; ticket_body "$id"; printf '\n'
    say "$id is a manual ticket. Do the steps above, then run:  ./autobuild.sh --done $id"
    exit 0
  fi
  [[ "$kind" == "agent" ]] || die "$id: Kind must be 'agent' or 'manual' (found '${kind:-none}')."
  verify="$(ticket_verify "$id")"; [[ -n "$verify" ]] || die "$id: missing Verify line."
  branch="ticket/$(ticket_slug "$id")"
  say "=== $id · $title ==="
  if (( DRY )); then
    say "would use branch $branch; PR flow: $(pr_enabled && echo yes || echo no)"
    run_tirion "$id" "build" "$STATE/prompts/$id.md" || true
    run_verify "$id" "$verify" "verify" || true
    return 0
  fi

  if [[ "$(git branch --show-current)" == "$branch" ]]; then
    say "$id · continuing on existing branch $branch"
    [[ -f "$STATE/session/$id" ]] && SID="$(cat "$STATE/session/$id")"
  else
    [[ -z "$(git status --porcelain)" ]] || die "Working tree is not clean. Commit or stash, then re-run."
    git checkout -q "$MAIN"
    if pr_enabled; then git pull -q --ff-only origin "$MAIN"; fi
    if git show-ref --verify --quiet "refs/heads/$branch"; then
      git checkout -q "$branch"
      [[ -f "$STATE/session/$id" ]] && SID="$(cat "$STATE/session/$id")"
      # bring an older ticket branch up to date; if that conflicts, start it again from main
      if ! git merge -q --no-edit "$MAIN" >/dev/null 2>&1; then
        warn "$id · branch $branch conflicts with $MAIN; starting the ticket again from $MAIN"
        git merge --abort >/dev/null 2>&1 || true
        git checkout -q "$MAIN"; git branch -D "$branch" >/dev/null
        git checkout -q -b "$branch"; SID=""; rm -f "$STATE/session/$id"
      fi
    else
      git checkout -q -b "$branch"
    fi
  fi

  prompt="$(write_ticket_prompt "$id" "$verify")"
  tirion_with_retry "$id" "build" "$prompt"
  until run_verify "$id" "$verify" "verify$round"; do
    round=$((round + 1))
    (( round > MAX_FIX )) && die "$id: verify still failing after $MAX_FIX fix rounds. Branch $branch is left for you; see $LOGS/$id.verify*.log"
    tirion_with_retry "$id" "fix$round" "$(write_fix_prompt "$id" "$round" "the verify command ($verify)" "$LOGS/$id.verify$((round - 1)).log")"
  done

  if [[ -z "$(git status --porcelain)" ]] && (( $(git rev-list --count "$MAIN..HEAD") == 0 )); then
    die "$id: Tirion produced no changes. See $LOGS/$id.build.*.json and docs/BLOCKERS.md"
  fi
  commit_work "$id" "$title"

  if pr_enabled; then finish_with_pr "$id" "$title" "$branch" "$verify"
  else finish_locally "$id" "$title" "$branch"; fi
  mark_done "$id"; rm -f "$STATE/session/$id" "$STATE/failed/$id"
  say "$id · done"
}

# -------------------------------------------------------------------- main ----

[[ -f "$TICKETS_FILE" ]] || die "No $TICKETS_FILE here. Run from the repo root."
ACTION="run"; TARGET=""
while (( $# )); do
  case "$1" in
    --list) ACTION="list" ;;
    --dry-run) DRY=1 ;;
    --only) ONLY="${2:?--only needs a ticket id}"; shift ;;
    --from) FROM="${2:?--from needs a ticket id}"; shift ;;
    --done) ACTION="done"; TARGET="${2:?--done needs a ticket id}"; shift ;;
    --reset) ACTION="reset"; TARGET="${2:?--reset needs a ticket id}"; shift ;;
    -h|--help) sed -n '2,36p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) die "Unknown option: $1 (try --help)" ;;
  esac
  shift
done

known() { grep -qx "$1" <<<"$(ticket_ids)" || die "No ticket $1 in $TICKETS_FILE."; }
case "$ACTION" in
  list)  list_tickets; exit 0 ;;
  done)  known "$TARGET"; mark_done "$TARGET"; say "$TARGET marked done."; exit 0 ;;
  reset) known "$TARGET"; rm -f "$STATE/done/$TARGET" "$STATE/session/$TARGET"; say "$TARGET reset."; exit 0 ;;
esac

for tool in git jq; do command -v "$tool" >/dev/null 2>&1 || die "Missing required tool: $tool"; done
git rev-parse --is-inside-work-tree >/dev/null 2>&1 || die "Not a git repository."
cd "$(git rev-parse --show-toplevel)"
if (( ! DRY )); then
  command -v "$TIRION_BIN" >/dev/null 2>&1 || die "Cannot find '$TIRION_BIN'. Install Tirion or set TIRION_BIN."
  git config user.name >/dev/null || die "Set git user.name and user.email first."
  mkdir -p "$STATE/done" "$STATE/session" "$STATE/prompts" "$LOGS"
  grep -qxF '.autobuild/' .git/info/exclude 2>/dev/null || echo '.autobuild/' >>.git/info/exclude
  exec 9>"$STATE/lock"
  flock -n 9 || die "Another autobuild is already running in this repo."
  if [[ -n "${TIRION_VORTEX_TOKEN:-}" ]]; then
    "$TIRION_BIN" vortex status >/dev/null 2>&1 || warn "Vortex token is set but 'tirion vortex status' is not ready; runs will go ahead without SonarQube checks."
  fi
  say "PR flow: $(pr_enabled && echo 'on (push, PR, checks, squash-merge)' || echo 'off (local squash-merge)')"
fi

# park_ticket <id>: keep whatever exists on the ticket branch, go back to main
park_ticket() {
  local id="$1" cur
  stop_child
  cur="$(git branch --show-current)"
  if [[ -n "$(git status --porcelain)" ]]; then
    if [[ "$cur" == "$MAIN" ]]; then git stash push -q -u -m "autobuild $id leftovers" || true
    else git add -A; git commit -q -m "$id: work in progress (parked by autobuild)" || true; fi
  fi
  if [[ "$cur" != "$MAIN" ]]; then
    if pr_enabled; then git push -q -u origin "$cur" >/dev/null 2>&1 || true; fi
    git checkout -q "$MAIN"
  fi
  mkdir -p "$STATE/failed"; date -u +%FT%TZ >"$STATE/failed/$id"
  rm -f "$STATE/session/$id"
  warn "$id parked. Its branch is kept; it will be tried again in a later pass."
}

summary() {
  local id d=0 p=0 w=0
  for id in $(ticket_ids); do
    if is_done "$id"; then d=$((d + 1)); elif is_parked "$id"; then p=$((p + 1)); else w=$((w + 1)); fi
  done
  say "Summary: $d done, $p parked, $w not started."
  (( p + w == 0 ))
}

[[ -n "$ONLY" ]] && known "$ONLY"
[[ -n "$FROM" ]] && known "$FROM"
mkdir -p "$STATE/failed" 2>/dev/null || true

if [[ -n "$ONLY" || $DRY -eq 1 ]]; then
  for id in $(ticket_ids); do
    if [[ -n "$ONLY" && "$id" != "$ONLY" ]]; then continue; fi
    if [[ -z "$ONLY" ]] && is_done "$id"; then continue; fi
    run_ticket "$id"
  done
  (( DRY )) || say "Finished."
  exit 0
fi

pass=1
while (( pass <= PASSES )); do
  progressed=0; started=0; halted=""
  for id in $(ticket_ids); do
    if [[ -n "$FROM" && $started -eq 0 ]]; then
      if [[ "$id" == "$FROM" ]]; then started=1; else continue; fi
    fi
    if is_done "$id"; then continue; fi
    if [[ "$(ticket_kind "$id")" == "manual" ]]; then halted="$id"; break; fi
    needs="$(unmet_needs "$id")"
    if [[ -n "$needs" ]]; then say "$id waits for: $needs"; continue; fi
    rc=0
    set +e
    ( set -e; run_ticket "$id" )
    rc=$?
    set -e
    if (( rc == 130 )); then exit 130; fi
    if (( rc == 0 )) && is_done "$id"; then progressed=1; else park_ticket "$id"; fi
  done
  parked_now=0
  for id in $(ticket_ids); do if is_parked "$id" && ! is_done "$id"; then parked_now=$((parked_now + 1)); fi; done
  if [[ -n "$halted" && $parked_now -eq 0 ]]; then
    printf '\n'; ticket_body "$halted"; printf '\n'
    say "$halted is a manual ticket. Do the steps above, then run:  ./autobuild.sh --done $halted"
    summary || true
    exit 0
  fi
  if summary; then say "No pending tickets left."; exit 0; fi
  (( progressed )) || { warn "Pass $pass made no progress."; break; }
  pass=$((pass + 1))
  if (( pass <= PASSES )); then say "Starting pass $pass for parked or waiting tickets."; fi
done
warn "Build stopped with unfinished tickets. Logs: $LOGS   Blockers: docs/BLOCKERS.md"
exit 1
