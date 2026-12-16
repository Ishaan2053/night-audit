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
# Manual tickets stop the script until you mark them:  ./autobuild.sh --done T02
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

set -Eeuo pipefail

TIRION_BIN="${TIRION_BIN:-tirion}"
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
is_done()      { [[ -f "$STATE/done/$1" ]]; }
mark_done()    { mkdir -p "$STATE/done"; date -u +%FT%TZ >"$STATE/done/$1"; }

list_tickets() {
  local id
  for id in $(ticket_ids); do
    printf '%-4s %-7s %-8s %s\n' "$id" "$(ticket_kind "$id")" \
      "$(is_done "$id" && echo done || echo pending)" "$(ticket_title "$id")"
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
  [[ -n "$SID" ]] && args+=(--resume "$SID")
  if [[ "$ALLOW_NET" == "all" ]]; then args+=(--allow-network)
  elif [[ -n "$ALLOW_NET" ]]; then args+=("--allow-network=$ALLOW_NET"); fi
  args+=("${EXTRA_ARGS[@]}")

  if (( DRY )); then say "would run: $TIRION_BIN ${args[*]}"; return 0; fi
  say "$id · Tirion run '$label' (timeout ${TIMEOUT}s) — log: $out"
  rc=0; "$TIRION_BIN" "${args[@]}" >"$out" 2>"$err" || rc=$?

  local sid=""
  sid="$(jq -r '.session_id // empty' "$out" 2>/dev/null || true)"
  if [[ -n "$sid" ]]; then SID="$sid"; printf '%s' "$SID" >"$STATE/session/$id"; fi
  say "$id · Tirion exit $rc, outcome: $(jq -r '(.outcome.status // .outcome // "unknown") | tostring' "$out" 2>/dev/null || echo unreadable)"
  return "$rc"
}

# tirion_with_retry <id> <label> <prompt-file>
#   75  (provider connection lost) -> retry with backoff, up to 3 times
#   143 (timeout)                  -> one more run that continues the session
#   2/3 (bad arguments / unknown session) -> stop; this is a script or setup problem
#   0/1 -> return; the Verify command decides whether the ticket is finished
tirion_with_retry() {
  local id="$1" label="$2" prompt="$3" rc try=0 resumed=0
  while :; do
    rc=0; run_tirion "$id" "$label.$try" "$prompt" || rc=$?
    case "$rc" in
      0|1) return 0 ;;
      75)  try=$((try + 1))
           (( try > 3 )) && die "$id: provider connection kept failing. See $LOGS/$id.$label.*.stderr"
           warn "$id: provider connection lost; retry $try/3 in $((BACKOFF * try))s"
           sleep $((BACKOFF * try)) ;;
      143) (( resumed )) && { warn "$id: timed out twice; continuing to verification"; return 0; }
           resumed=1; try=$((try + 1))
           printf 'You ran out of time. Continue the same ticket where you stopped and finish it.\n' >"$STATE/prompts/$id.continue.md"
           prompt="$PWD/$STATE/prompts/$id.continue.md" ;;
      3)   warn "$id: saved session is unknown to Tirion; starting a fresh session"
           SID=""; rm -f "$STATE/session/$id"; try=$((try + 1))
           (( try > 3 )) && die "$id: Tirion keeps rejecting the run (exit 3)." ;;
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

--- TICKET ---
EOF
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
  git push -q -u origin "$branch"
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
  git pull -q --ff-only origin "$MAIN"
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
      git checkout -q "$branch"; [[ -f "$STATE/session/$id" ]] && SID="$(cat "$STATE/session/$id")"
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
  mark_done "$id"; rm -f "$STATE/session/$id"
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

known() { ticket_ids | grep -qx "$1" || die "No ticket $1 in $TICKETS_FILE."; }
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

[[ -n "$ONLY" ]] && known "$ONLY"
[[ -n "$FROM" ]] && known "$FROM"
started=0
for id in $(ticket_ids); do
  if [[ -n "$ONLY" ]]; then [[ "$id" == "$ONLY" ]] || continue; fi
  if [[ -n "$FROM" && $started -eq 0 ]]; then [[ "$id" == "$FROM" ]] && started=1 || continue; fi
  if is_done "$id" && [[ -z "$ONLY" ]]; then continue; fi
  run_ticket "$id"
done
(( DRY )) || say "No pending tickets left."
