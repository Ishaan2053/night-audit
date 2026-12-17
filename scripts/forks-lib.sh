# shellcheck shell=bash
# What setup-forks.sh and reset-forks.sh share. Sourced, not run. Works with Bash 3.2 and without
# GNU-only options. Optional: FORKS_DIR (default ~/code/forks), POLL_SECONDS (default 15).

root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
forks_dir="${FORKS_DIR:-$HOME/code/forks}"
poll="${POLL_SECONDS:-15}"
sonar_api="https://sonarcloud.io/api"
workflow="nightaudit.yml"

log() { printf '%s\n' "$*" >&2; }
die() { log "$(basename -- "$0" .sh): $*"; exit 1; }

# Checks the environment and sets `owner`, the GitHub account that has the forks.
check_environment() {
  local name tool
  for name in GITHUB_TOKEN SONAR_TOKEN SONAR_ORGANIZATION; do
    [[ -n "${!name:-}" ]] || die "$name is not set"
  done
  for tool in gh git curl jq node; do
    command -v "$tool" >/dev/null || die "$tool is not installed"
  done
  [[ "$SONAR_ORGANIZATION" =~ ^[A-Za-z0-9_.-]+$ ]] || die "SONAR_ORGANIZATION is not an organization key"
  owner="$(gh api user -q .login)"
}

# The tokens go through stdin, so that they do not show up in the process list.
sonar() { # sonar <GET|POST> <path and query>
  printf 'header = "Authorization: Bearer %s"\n' "$SONAR_TOKEN" |
    curl -sS --fail-with-body --max-time 30 --config - --request "$1" "$sonar_api/$2"
}

# Fails when the fork does not exist. Stops the script when the repository is not a fork of <upstream>.
fork_exists() { # <upstream> <fork>
  local parent
  if parent="$(gh api "repos/$2" -q '.parent.full_name // "none"' 2>&1)"; then
    [[ "$parent" == "$1" ]] || die "$2 exists but is not a fork of $1 (parent: $parent)"
    return 0
  fi
  [[ "$parent" == *"HTTP 404"* ]] || die "cannot read $2: $parent"
  return 1
}

ensure_clone() { # <upstream> <fork> <dir>
  [[ -d "$3/.git" ]] || git clone -q "https://github.com/$2.git" "$3" >&2
  [[ "$(git -C "$3" config remote.origin.url)" == "https://github.com/$2.git" ]] || die "origin of $3 is not $2"
  git -C "$3" config remote.upstream.url >/dev/null ||
    git -C "$3" remote add upstream "https://github.com/$1.git"
  git -C "$3" fetch -q origin
  git -C "$3" fetch -q upstream
}

require_clean() { # <dir>
  local changes
  changes="$(git -C "$1" status --porcelain --untracked-files=no)"
  [[ -z "$changes" ]] || die "$1 has uncommitted changes"
}

# Commits the files of `nightaudit init` on top of what is checked out in <dir>. Pushes nothing.
write_setup() { # <dir> <sonar key> [<agents.model>]
  (cd "$1" && node "$root/src/cli/index.ts" init) >&2
  # `init` takes the key from the GitHub owner, whose case can differ from the organization's.
  sed -i.bak -E "s|^( *projectKey:).*|\1 $2|" "$1/nightaudit.yml"
  sed -i.bak -E "s|^(sonar\.projectKey=).*|\1$2|" "$1/sonar-project.properties"
  if [[ -n "${3:-}" ]]; then
    sed -i.bak -E "s|^(  model:) none|\1 $3|" "$1/nightaudit.yml"
    grep -q "^  model: $3" "$1/nightaudit.yml" || die "could not set agents.model in nightaudit.yml"
  fi
  rm "$1/nightaudit.yml.bak" "$1/sonar-project.properties.bak"
  git -C "$1" add nightaudit.yml sonar-project.properties ".github/workflows/$workflow"
  git -C "$1" commit -q -m "Set up Night Audit"
}

# Prints "<conclusion> <url>" of the newest Night Audit workflow run on a commit, or nothing.
newest_run() { # <fork> <sha>
  gh api "repos/$1/actions/workflows/$workflow/runs?head_sha=$2" \
    -q '.workflow_runs[0] // empty | "\(.conclusion // "pending") \(.html_url)"' 2>/dev/null || true
}

# Prints the same once the run has ended. A run with the URL <earlier> does not count.
wait_for_ci() { # <fork> <sha> [<earlier>]
  local row="" tries=0
  while [[ $tries -lt 80 ]]; do
    row="$(newest_run "$1" "$2")"
    [[ -z "${3:-}" || "${row#* }" != "$3" ]] || row=""
    [[ -z "$row" || "$row" == pending* ]] || break
    tries=$((tries + 1))
    # Without any run after a while, GitHub did not start one.
    [[ -n "$row" || $tries -lt 12 ]] || break
    sleep "$poll"
  done
  printf '%s\n' "${row:-no-run https://github.com/$1/actions}"
}
