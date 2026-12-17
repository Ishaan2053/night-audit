#!/usr/bin/env bash
# prepare.sh — the last hands-on step. Run it once inside WSL2 Ubuntu, answer its
# few questions, and leave. It finishes ticket T02 by command and then starts the
# unattended build (T03 to T19).
#
#   bash /mnt/c/Users/<you>/Downloads/prepare.sh
#
# What it asks you for:
#   - your SonarQube Cloud token (typed hidden; My Account > Security > Generate Token)
#   - optionally a Slack webhook URL for the morning report (Enter to skip)
#   - a yes/no only if something looks wrong before the build starts
#
# Optional settings:
#   FILES_DIR=/path     folder holding the new autobuild.sh, TICKETS.md, OPERATOR.md
#   REPO_DIR=~/code/night-audit
#   START_BUILD=1       set to 0 to prepare without starting the build

set -Eeuo pipefail

REPO_DIR="${REPO_DIR:-$HOME/code/night-audit}"
START_BUILD="${START_BUILD:-1}"
ENV_FILE="$HOME/.nightaudit.env"
SONAR="https://sonarcloud.io"
NEW_FILES=(autobuild.sh TICKETS.md OPERATOR.md)
export PATH="$HOME/.local/bin:$PATH"

step() { printf '\n\033[1m== %s ==\033[0m\n' "$*"; }
ok()   { printf '   ok: %s\n' "$*"; }
note() { printf '\033[33m   %s\033[0m\n' "$*"; }
die()  { printf '\033[31mStopped: %s\033[0m\n' "$*" >&2; exit 1; }
ask_yes() { local a; read -r -p "$1 [y/N] " a </dev/tty; [[ "$a" =~ ^[Yy] ]]; }
trap 'printf "\033[31mStopped at line %s. Fix the error above and run prepare.sh again; finished steps are skipped.\033[0m\n" "$LINENO" >&2' ERR

sonar_get()  { curl -fsS --max-time 30 -u "$SONAR_TOKEN:" "$SONAR/$1"; }
sonar_post() { curl -sS  --max-time 30 -o /dev/null -w '%{http_code}' -u "$SONAR_TOKEN:" -X POST "$SONAR/$1"; }

# ---- repo state -------------------------------------------------------------
step "Repository"
[[ -d "$REPO_DIR/.git" ]] || die "No repo at $REPO_DIR. Set REPO_DIR=/path/to/night-audit."
cd "$REPO_DIR"
if [[ -f .autobuild/lock ]] && ! flock -n .autobuild/lock true; then
  die "A build is still running. Stop it first (Ctrl+C in its window)."
fi
branch="$(git branch --show-current)"
if [[ "$branch" != "main" ]]; then
  note "You are on '$branch' with unfinished ticket work."
  ask_yes "Save that work on its branch and switch to main?" || die "Left as it is."
  git add -A; git commit -q -m "Work in progress (saved by prepare.sh)" || true
  git checkout -q main
fi
[[ -z "$(git status --porcelain)" ]] || die "main has uncommitted changes. Commit or remove them, then run again."
git pull -q --ff-only origin main
[[ -f .autobuild/done/T01 ]] || note "T01 is not marked done; the build will start with it."
ok "on main, clean, up to date"

# ---- new files ---------------------------------------------------------------
step "Installing the updated build files"
has_all() { local f; for f in "${NEW_FILES[@]}"; do [[ -f "$1/$f" ]] || return 1; done; }
if [[ -z "${FILES_DIR:-}" ]]; then
  for d in "$(dirname "$(readlink -f "$0")")" /mnt/c/Users/*/Downloads /mnt/d/Downloads; do
    if [[ -d "$d" ]] && has_all "$d"; then FILES_DIR="$d"; break; fi
  done
fi
[[ -n "${FILES_DIR:-}" ]] && has_all "$FILES_DIR" || die "Could not find ${NEW_FILES[*]} together. Run: FILES_DIR=/path/to/folder bash prepare.sh"
for f in "${NEW_FILES[@]}"; do
  [[ "$FILES_DIR/$f" -ef "$f" ]] || cp "$FILES_DIR/$f" "$f"   # already in place when run from the repo
  sed -i 's/\r$//' "$f"
done
chmod +x autobuild.sh
grep -q '^Needs:' TICKETS.md || die "$FILES_DIR/TICKETS.md is the old version (no Needs: lines). Download the new one."
grep -q 'park_ticket' autobuild.sh || die "$FILES_DIR/autobuild.sh is the old version. Download the new one."
ok "using files from $FILES_DIR"

# ---- SonarQube token ---------------------------------------------------------
step "SonarQube Cloud"
if [[ -f "$ENV_FILE" ]]; then set -a; . "$ENV_FILE"; set +a; fi
if [[ -z "${SONAR_TOKEN:-}" ]]; then
  printf '   Create a token at %s/account/security (any name), then paste it here.\n' "$SONAR"
  read -r -s -p "   SonarQube token (hidden): " SONAR_TOKEN </dev/tty; printf '\n'
fi
[[ "$(sonar_get api/authentication/validate | jq -r .valid)" == "true" ]] || die "SonarQube rejected that token."
ok "token is valid"

GH_USER="$(gh api user -q .login)"
REPO_NAME="$(basename "$(git remote get-url origin)" .git)"
if [[ -z "${SONAR_ORGANIZATION:-}" ]]; then
  orgs="$(sonar_get 'api/organizations/search?member=true' | jq -r '.organizations[].key')"
  if [[ "$(wc -w <<<"$orgs")" -eq 1 ]]; then SONAR_ORGANIZATION="$orgs"
  elif grep -qix "$GH_USER" <<<"$orgs"; then SONAR_ORGANIZATION="$(grep -ix "$GH_USER" <<<"$orgs")"
  else printf '   Your organisations: %s\n' "$(tr '\n' ' ' <<<"$orgs")"
       read -r -p "   Organisation key to use: " SONAR_ORGANIZATION </dev/tty; fi
fi
if [[ -z "${SONAR_PROJECT_KEY:-}" ]]; then
  SONAR_PROJECT_KEY="$( { sonar_get "api/components/search?organization=$SONAR_ORGANIZATION&qualifiers=TRK&ps=500" || echo '{}'; } \
      | jq -r --arg n "$REPO_NAME" '[.components[]? | select(.name == $n or (.key | endswith("_" + $n)))][0].key // empty')"
  [[ -n "$SONAR_PROJECT_KEY" ]] || read -r -p "   Project key for $REPO_NAME (shown on its SonarQube Information page): " SONAR_PROJECT_KEY </dev/tty
fi
sonar_get "api/components/show?component=$SONAR_PROJECT_KEY" >/dev/null || die "Project '$SONAR_PROJECT_KEY' not found in organisation '$SONAR_ORGANIZATION'."
ok "organisation $SONAR_ORGANIZATION, project $SONAR_PROJECT_KEY"

code="$(sonar_post "api/autoscan/activation?projectKey=$SONAR_PROJECT_KEY&enable=false" || true)"
if [[ "$code" =~ ^2 ]]; then ok "automatic analysis switched off"
else
  note "Could not switch automatic analysis off by command (HTTP $code)."
  note "In SonarQube: open the project > Administration > Analysis Method > turn 'Automatic Analysis' OFF."
  read -r -p "   Press Enter when it is off... " _ </dev/tty
fi

# ---- secrets and env file ----------------------------------------------------
step "Secrets"
gh secret set SONAR_TOKEN --body "$SONAR_TOKEN" >/dev/null
ok "SONAR_TOKEN stored as a GitHub Actions secret on $GH_USER/$REPO_NAME"
if [[ -z "${NIGHTAUDIT_SLACK_WEBHOOK:-}" ]]; then
  read -r -p "   Slack incoming-webhook URL for reports (Enter to skip): " NIGHTAUDIT_SLACK_WEBHOOK </dev/tty || true
fi
umask 077
{
  printf 'SONAR_TOKEN=%q\n' "$SONAR_TOKEN"
  printf 'SONAR_ORGANIZATION=%q\n' "$SONAR_ORGANIZATION"
  printf 'SONAR_PROJECT_KEY=%q\n' "$SONAR_PROJECT_KEY"
  printf 'GITHUB_TOKEN=%q\n' "$(gh auth token)"
  printf 'NIGHTAUDIT_SLACK_WEBHOOK=%q\n' "${NIGHTAUDIT_SLACK_WEBHOOK:-}"
} >"$ENV_FILE"
chmod 600 "$ENV_FILE"
umask 022
ok "wrote $ENV_FILE (readable only by you; the build loads it)"

# ---- commit to main ----------------------------------------------------------
step "Updating main"
if [[ -f sonar-project.properties ]]; then
  for kv in "sonar.organization=$SONAR_ORGANIZATION" "sonar.projectKey=$SONAR_PROJECT_KEY"; do
    k="${kv%%=*}"
    if grep -q "^$k=" sonar-project.properties; then sed -i "s|^$k=.*|$kv|" sonar-project.properties
    else printf '%s\n' "$kv" >>sonar-project.properties; fi
  done
else
  note "sonar-project.properties is missing; T01 may not have merged. The build will create it."
fi
git add -A
if ! git diff --cached --quiet; then
  git commit -q -m "Unattended build: updated tickets and script, SonarQube project settings"
  git push -q origin main
  ok "pushed"
else ok "nothing to change"; fi

# ---- CI and quality gate -----------------------------------------------------
step "CI and quality gate on main (up to 10 minutes)"
problem=""
sha="$(git rev-parse HEAD)"; t=0; concl=""
while (( t < 600 )); do
  row="$(gh run list --branch main --limit 5 --json headSha,status,conclusion -q "[.[] | select(.headSha == \"$sha\")][0] | \"\(.status) \(.conclusion)\"" 2>/dev/null || true)"
  if [[ "$row" == completed* ]]; then concl="${row#completed }"; break; fi
  sleep 15; t=$((t + 15))
done
case "$concl" in
  success) ok "CI passed" ;;
  "")      problem="CI did not finish in 10 minutes (or no workflow ran)"; note "$problem" ;;
  *)       problem="CI finished with: $concl"; note "$problem"
           run="$(gh run list --branch main --limit 1 --json databaseId -q '.[0].databaseId' 2>/dev/null || true)"
           [[ -n "$run" ]] && gh run view "$run" --log-failed 2>/dev/null | tail -n 25 || true ;;
esac
gate="$(sonar_get "api/qualitygates/project_status?projectKey=$SONAR_PROJECT_KEY" 2>/dev/null | jq -r '.projectStatus.status // "UNKNOWN"' || echo UNKNOWN)"
case "$gate" in
  OK)   ok "quality gate: Passed" ;;
  NONE) note "quality gate: no analysis yet (it appears after the first scan)" ;;
  *)    problem="${problem:+$problem; }quality gate is $gate"; note "quality gate: $gate" ;;
esac
printf '   Project page: %s/project/overview?id=%s\n' "$SONAR" "$SONAR_PROJECT_KEY"
if [[ -n "$problem" ]]; then
  note "If CI is broken on main, every ticket's pull request will fail its checks."
  ask_yes "Start the build anyway and let Tirion repair it in the first ticket?" || die "Not started. Send the output above and we fix it first."
fi

# ---- Omega and Tirion readiness ----------------------------------------------
step "Agent tools"
omega doctor >/tmp/omega-doctor.txt 2>&1 && ok "omega doctor passed" || { note "omega doctor reported problems (the spike ticket records them):"; tail -n 5 /tmp/omega-doctor.txt; }
if tirion vortex status >/dev/null 2>&1; then ok "Tirion: SonarQube checks (Vortex) are ready"
else note "Tirion: Vortex not set up; pull-request checks still enforce the quality gate"; fi
mkdir -p "$HOME/code/tirion-check"
out="$(cd "$HOME/code/tirion-check" && tirion --prompt "Reply with the single word READY" --mode ask --format result-json --timeout 180 2>/tmp/tirion-check.err)" || true
jq -e '(.final_text // "") | test("READY")' >/dev/null 2>&1 <<<"$out" || die "Tirion does not answer headless: $(tail -n 3 /tmp/tirion-check.err | tr '\n' ' ')"
ok "Tirion answers headless"

# ---- start --------------------------------------------------------------------
step "Build"
./autobuild.sh --done T00 >/dev/null
./autobuild.sh --done T02 >/dev/null
./autobuild.sh --list
cat <<EOF

Everything from here runs without you: tickets T03 to T19, in dependency order.
  - A ticket that cannot be finished is parked and retried later; the rest carry on.
  - Plan limits are waited out. Stalled runs are resumed.
  - It ends at T20 (official run, video, submission), which is yours.

Keep this window open and the laptop plugged in. Full log: $REPO_DIR/.autobuild/build.log
EOF
if [[ "$START_BUILD" == "1" ]]; then
  mkdir -p .autobuild
  ./autobuild.sh 2>&1 | tee -a .autobuild/build.log
else
  printf 'Start it with:  cd %s && ./autobuild.sh 2>&1 | tee -a .autobuild/build.log\n' "$REPO_DIR"
fi
