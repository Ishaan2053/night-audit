#!/usr/bin/env bash
# Sets up the demo forks: GitHub fork, local clone, GitHub Actions, SonarQube Cloud project and
# the files of `nightaudit init` on `main`. Then waits for CI and prints one table row per fork for
# docs/FORKS.md. Progress goes to stderr.
#
#   GITHUB_TOKEN=... SONAR_TOKEN=... SONAR_ORGANIZATION=... scripts/setup-forks.sh [--only ufo|humanize|pathe]
#
# Safe to run twice: what exists is kept. The history of the ufo and pathe forks is reset only while
# their `main` holds nothing but upstream commits, so replayed commits and merged fixes are never lost.
# Optional: FORKS_DIR (default ~/code/forks), POLL_SECONDS (default 15), UFO_FIX and PATHE_FIX (for tests).
set -euo pipefail

# shellcheck source=scripts/forks-lib.sh
source "$(dirname -- "${BASH_SOURCE[0]}")/forks-lib.sh"
# Replay must be able to feed this upstream fix first, so the ufo fork starts at its parent.
ufo_fix="${UFO_FIX:-5cd9e676711af3f4e4b5398ddf6ca8d52c1c7e1f}"
# pathe starts at the parent of the first commit of its replay window, 7534c0c..bc7477a.
pathe_fix="${PATHE_FIX:-7534c0cba5c688c255d39b338847f7a99ca406d1}"
only=""

usage() {
  log "Usage: scripts/setup-forks.sh [--only ufo|humanize|pathe]"
  exit 2
}

set_secret() { printf '%s' "$SONAR_TOKEN" | gh secret set SONAR_TOKEN --repo "$1" >&2; }

ensure_fork() { # <upstream> <fork>
  if fork_exists "$1" "$2"; then
    log "fork exists"
    return
  fi
  gh repo fork "$1" --clone=false >&2
  local tries=0
  until gh api "repos/$2/branches/main" >/dev/null 2>&1; do
    tries=$((tries + 1))
    [[ $tries -lt 20 ]] || die "GitHub did not finish the fork $2"
    sleep "$poll"
  done
}

ensure_sonar_project() { # <key> <name>
  local found
  found="$(sonar GET "projects/search?organization=$SONAR_ORGANIZATION&projects=$1" | jq '.components | length')"
  if [[ "$found" == 0 ]]; then
    sonar POST "projects/create?organization=$SONAR_ORGANIZATION&project=$1&name=$2&visibility=public&newCodeDefinitionType=previous_version&newCodeDefinitionValue=previous_version" >/dev/null
    log "created SonarQube project $1"
  fi
  # The Free plan analyses only the main branch, so its name has to match.
  local branch
  branch="$(sonar GET "project_branches/list?project=$1" | jq -r '.branches[] | select(.isMain) | .name')"
  [[ "$branch" == main ]] || sonar POST "project_branches/rename?project=$1&name=main" >/dev/null
  sonar POST "autoscan/activation?projectKey=$1&enable=false" >&2 ||
    log "NEEDS A HUMAN: automatic analysis of $1 could not be switched off"
}

# Moves `main` of the fork back to <base>. Refuses when that would lose a commit that upstream lacks.
reset_main() { # <dir> <base>
  local now
  now="$(git -C "$1" rev-parse origin/main)"
  [[ "$now" != "$2" ]] || return 0
  git -C "$1" merge-base --is-ancestor "$now" upstream/main || die "main of $1 has its own commits; not resetting it"
  log "resetting main to $2"
  git -C "$1" push -q --force-with-lease="main:$now" origin "$2:refs/heads/main"
  git -C "$1" fetch -q origin
}

commit_setup() { # <dir> <sonar key> [<agents.model>]
  require_clean "$1"
  git -C "$1" checkout -q -B main origin/main
  write_setup "$1" "$2" "${3:-}"
  git -C "$1" push -q origin main
}

# Prints the quality gate status of `main`, once SonarQube has processed this commit.
read_gate() { # <sonar key> <sha>
  local analysed="" tries=0
  while [[ $tries -lt 20 ]]; do
    analysed="$(sonar GET "project_branches/list?project=$1" | jq -r '.branches[] | select(.isMain) | .commit.sha // ""')"
    [[ "$analysed" != "$2" ]] || break
    tries=$((tries + 1))
    sleep "$poll"
  done
  [[ "$analysed" == "$2" ]] || { printf 'no analysis of this commit\n'; return; }
  sonar GET "qualitygates/project_status?projectKey=$1" | jq -r '.projectStatus.status'
}

# The gate judges new code, so SonarQube has no status before the second analysis. Runs CI once more.
analyse_again() { # <fork> <sha> <run url>
  log "first analysis only; running CI again for a gate status"
  gh run rerun "${3##*/}" --repo "$1" >&2
  sleep "$poll" # until GitHub no longer shows the earlier result
  wait_for_ci "$1" "$2"
}

setup() { # <upstream> [<commit whose parent becomes main> [<agents.model>]]
  local name="${1#*/}"
  local fork="$owner/$name" dir="$forks_dir/$name" key="${SONAR_ORGANIZATION}_$name"
  log "== $fork"
  ensure_fork "$1" "$fork"
  ensure_clone "$1" "$fork" "$dir"
  gh api --silent -X PUT "repos/$fork/actions/permissions" -F enabled=true -f allowed_actions=all
  ensure_sonar_project "$key" "$name"
  set_secret "$fork"
  if git -C "$dir" cat-file -e origin/main:nightaudit.yml 2>/dev/null; then
    log "main is already set up"
  else
    [[ -z "${2:-}" ]] || reset_main "$dir" "$(git -C "$dir" rev-parse "$2^")"
    commit_setup "$dir" "$key" "${3:-}"
  fi

  local sha ci gate="not read"
  sha="$(git -C "$dir" rev-parse origin/main)"
  log "waiting for CI on $sha"
  ci="$(wait_for_ci "$fork" "$sha")"
  [[ "$ci" != success* ]] || gate="$(read_gate "$key" "$sha")"
  if [[ "$gate" == NONE ]]; then
    ci="$(analyse_again "$fork" "$sha" "${ci#* }")"
    sleep "$poll" # SonarQube processes the report after CI has ended
    gate="$(read_gate "$key" "$sha")"
  fi
  printf '| [%s](https://github.com/%s) | [`%s`](https://sonarcloud.io/project/overview?id=%s) | `%s` | [%s](%s) | %s |\n' \
    "$fork" "$fork" "$key" "$key" "$sha" "${ci%% *}" "${ci#* }" "$gate"
}

wanted() { [[ -z "$only" || "$only" == "$1" ]]; }

while [[ $# -gt 0 ]]; do
  case "$1" in
    --only)
      [[ "${2:-}" == ufo || "${2:-}" == humanize || "${2:-}" == pathe ]] || usage
      [[ -z "$only" ]] || usage
      only="$2"
      shift ;;
    *) usage ;;
  esac
  shift
done

check_environment
mkdir -p "$forks_dir"
printf '| Fork | SonarQube project | `main` | CI | Quality gate |\n|---|---|---|---|---|\n'
! wanted ufo || setup unjs/ufo "$ufo_fix"
! wanted humanize || setup python-humanize/humanize
# Set up with the agents on, as reset-forks.sh does for the others.
! wanted pathe || setup unjs/pathe "$pathe_fix" claude-plan
