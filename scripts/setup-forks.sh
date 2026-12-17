#!/usr/bin/env bash
# Sets up the two demo forks: GitHub fork, local clone, GitHub Actions, SonarQube Cloud project and
# the files of `nightaudit init` on `main`. Then waits for CI and prints one table row per fork for
# docs/FORKS.md. Progress goes to stderr.
#
#   GITHUB_TOKEN=... SONAR_TOKEN=... SONAR_ORGANIZATION=... scripts/setup-forks.sh
#
# Safe to run twice: what exists is kept. The history of the ufo fork is reset only while its `main`
# holds nothing but upstream commits, so replayed commits and merged fixes are never lost.
# Optional: FORKS_DIR (default ~/code/forks), POLL_SECONDS (default 15), UFO_FIX (for tests).
set -euo pipefail

root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
forks_dir="${FORKS_DIR:-$HOME/code/forks}"
poll="${POLL_SECONDS:-15}"
sonar_api="https://sonarcloud.io/api"
workflow="nightaudit.yml"
# Replay must be able to feed this upstream fix first, so the ufo fork starts at its parent.
ufo_fix="${UFO_FIX:-5cd9e676711af3f4e4b5398ddf6ca8d52c1c7e1f}"

log() { printf '%s\n' "$*" >&2; }
die() { log "setup-forks: $*"; exit 1; }

# The tokens go through stdin, so that they do not show up in the process list.
sonar() { # sonar <GET|POST> <path and query>
  printf 'header = "Authorization: Bearer %s"\n' "$SONAR_TOKEN" |
    curl -sS --fail-with-body --max-time 30 --config - --request "$1" "$sonar_api/$2"
}

set_secret() { printf '%s' "$SONAR_TOKEN" | gh secret set SONAR_TOKEN --repo "$1" >&2; }

ensure_fork() { # <upstream> <fork>
  local parent
  if parent="$(gh api "repos/$2" -q '.parent.full_name // "none"' 2>&1)"; then
    [[ "$parent" == "$1" ]] || die "$2 exists but is not a fork of $1 (parent: $parent)"
    log "fork exists"
    return
  fi
  [[ "$parent" == *"HTTP 404"* ]] || die "cannot read $2: $parent"
  gh repo fork "$1" --clone=false >&2
  local tries=0
  until gh api "repos/$2/branches/main" >/dev/null 2>&1; do
    tries=$((tries + 1))
    [[ $tries -lt 20 ]] || die "GitHub did not finish the fork $2"
    sleep "$poll"
  done
}

ensure_clone() { # <upstream> <fork> <dir>
  [[ -d "$3/.git" ]] || git clone -q "https://github.com/$2.git" "$3" >&2
  [[ "$(git -C "$3" config remote.origin.url)" == "https://github.com/$2.git" ]] || die "origin of $3 is not $2"
  git -C "$3" config remote.upstream.url >/dev/null ||
    git -C "$3" remote add upstream "https://github.com/$1.git"
  git -C "$3" fetch -q origin
  git -C "$3" fetch -q upstream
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

commit_setup() { # <dir> <sonar key>
  [[ -z "$(git -C "$1" status --porcelain --untracked-files=no)" ]] || die "$1 has uncommitted changes"
  git -C "$1" checkout -q -B main origin/main
  (cd "$1" && node "$root/src/cli/index.ts" init) >&2
  # `init` takes the key from the GitHub owner, whose case can differ from the organization's.
  sed -i.bak -E "s|^( *projectKey:).*|\1 $2|" "$1/nightaudit.yml"
  sed -i.bak -E "s|^(sonar\.projectKey=).*|\1$2|" "$1/sonar-project.properties"
  rm "$1/nightaudit.yml.bak" "$1/sonar-project.properties.bak"
  git -C "$1" add nightaudit.yml sonar-project.properties ".github/workflows/$workflow"
  git -C "$1" commit -q -m "Set up Night Audit"
  git -C "$1" push -q origin main
}

# Prints "<conclusion> <url>" of the Night Audit workflow on a commit.
wait_for_ci() { # <fork> <sha>
  local row="" tries=0
  while [[ $tries -lt 80 ]]; do
    row="$(gh api "repos/$1/actions/workflows/$workflow/runs?head_sha=$2" \
      -q '.workflow_runs[0] // empty | "\(.conclusion // "pending") \(.html_url)"' 2>/dev/null || true)"
    [[ -z "$row" || "$row" == pending* ]] || break
    tries=$((tries + 1))
    # Without any run after a while, GitHub did not start one.
    [[ -n "$row" || $tries -lt 12 ]] || break
    sleep "$poll"
  done
  printf '%s\n' "${row:-no-run https://github.com/$1/actions}"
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

setup() { # <upstream> [<commit whose parent becomes main>]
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
    commit_setup "$dir" "$key"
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

for name in GITHUB_TOKEN SONAR_TOKEN SONAR_ORGANIZATION; do
  [[ -n "${!name:-}" ]] || die "$name is not set"
done
for tool in gh git curl jq node; do
  command -v "$tool" >/dev/null || die "$tool is not installed"
done
[[ "$SONAR_ORGANIZATION" =~ ^[A-Za-z0-9_.-]+$ ]] || die "SONAR_ORGANIZATION is not an organization key"

owner="$(gh api user -q .login)"
mkdir -p "$forks_dir"
printf '| Fork | SonarQube project | `main` | CI | Quality gate |\n|---|---|---|---|---|\n'
setup unjs/ufo "$ufo_fix"
setup python-humanize/humanize
