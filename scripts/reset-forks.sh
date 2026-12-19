#!/usr/bin/env bash
# Moves `main` of the demo forks far back, so that replay has upstream commits to feed. It
# FORCE-PUSHES and closes pull requests: only the operator runs it, while no run or replay is active.
#
#   GITHUB_TOKEN=... SONAR_TOKEN=... SONAR_ORGANIZATION=... scripts/reset-forks.sh --dry-run
#   GITHUB_TOKEN=... SONAR_TOKEN=... SONAR_ORGANIZATION=... scripts/reset-forks.sh --yes [--only ufo|humanize|pathe]
#
# The old `main` stays on the fork as `archive-<date>-<sha>`, local state in `.nightaudit-archive/`.
# The new `main` is the branch `nightaudit-base`, so every reset gives the same commit. Safe to run
# again, also after it stopped half way. Needs the clones of setup-forks.sh.
# Optional: FORKS_DIR, POLL_SECONDS (see forks-lib.sh), UFO_BASE, HUMANIZE_BASE and PATHE_BASE (for tests).
set -euo pipefail

# shellcheck source=scripts/forks-lib.sh
source "$(dirname -- "${BASH_SOURCE[0]}")/forks-lib.sh"
ufo_base="${UFO_BASE:-f2857c73037af061718a777f521533432ac52504}"
humanize_base="${HUMANIZE_BASE:-471cd9b3492318ef639973d29ba929ca458068db}"
# The parent of 7534c0c, the first commit of pathe's replay window.
pathe_base="${PATHE_BASE:-c885fe6adf89b7e54b445a219d54f7602ca92e84}"
mode=""
only=""
new_head="" # set by choose_new_head
scratch=""
trap '[[ -z "$scratch" ]] || rm -rf "$scratch"' EXIT

usage() {
  log "Usage: scripts/reset-forks.sh --yes|--dry-run [--only ufo|humanize|pathe]"
  log "It force-pushes to main of the forks. Look at --dry-run first."
  exit 2
}

# Every change goes through here, so that --dry-run prints exactly what would be done.
act() {
  if [[ "$mode" == dry-run ]]; then
    printf 'would run: %s\n' "$*"
  else
    log "+ $*"
    "$@" </dev/null >&2
  fi
}

# Stops when a run or a replay is using the ledger.
check_lock() { # <ledger>
  # acquireLock creates files, so a ledger that does not exist is left alone.
  [[ -e "$1" ]] || return 0
  node --no-warnings --input-type=module -e '
    import { pathToFileURL } from "node:url";
    const [library, ledger] = process.argv.slice(1);
    const { acquireLock } = await import(pathToFileURL(library).href);
    try {
      acquireLock(ledger)();
    } catch (error) {
      console.error(error.message);
      process.exit(1);
    }' "$root/src/ledger/lock.ts" "$1" || die "cannot lock $1"
}

check_start() { # <upstream> <fork> <dir> <base>
  fork_exists "$1" "$2" || die "$2 does not exist; run setup-forks.sh first"
  [[ -d "$3/.git" ]] || die "there is no clone in $3; run setup-forks.sh first"
  require_clean "$3"
  check_lock "$3/.nightaudit/ledger.jsonl"
  check_lock "$3/.nightaudit/replay.jsonl"
  ensure_clone "$1" "$2" "$3"
  git -C "$3" merge-base --is-ancestor "$4" upstream/main || die "$4 is not a commit of $1"
  local unpushed
  unpushed="$(git -C "$3" rev-list -n 1 refs/heads/main --not --remotes=origin)"
  [[ -z "$unpushed" ]] || die "main in $3 has commits that are not on the fork"
}

# Works in a temporary worktree: the checkout must not change before the old state is archived.
create_setup_commit() { # <dir> <sonar key> <base>
  scratch="$(mktemp -d "${TMPDIR:-/tmp}/nightaudit-reset.XXXXXX")"
  git -C "$1" worktree add -q --detach "$scratch/setup" "$3" >&2
  write_setup "$scratch/setup" "$2" claude-plan
  new_head="$(git -C "$scratch/setup" rev-parse HEAD)"
  git -C "$1" worktree remove --force "$scratch/setup"
  rm -rf "$scratch"
  scratch=""
}

choose_new_head() { # <dir> <sonar key> <base>
  # Asks the fork: the clone can still know a branch that was deleted there.
  new_head="$(git -C "$1" ls-remote origin refs/heads/nightaudit-base | cut -f1)"
  if [[ -n "$new_head" ]]; then
    [[ "$(git -C "$1" rev-parse "$new_head^@")" == "$3" ]] || die "the parent of nightaudit-base is not $3"
    log "using nightaudit-base, $new_head"
    return
  fi
  if [[ "$mode" == dry-run ]]; then
    printf 'would create: setup commit on %s with agents.model claude-plan\n' "$3"
    new_head="<setup commit>"
  else
    create_setup_commit "$1" "$2" "$3"
  fi
  act git -C "$1" push -q origin "$new_head:refs/heads/nightaudit-base"
}

remove_fix_branches() { # <fork> <dir>
  local numbers number refs ref
  numbers="$(gh pr list --repo "$1" --state open --limit 1000 --json number,headRefName,isCrossRepository \
    --jq '.[] | select((.isCrossRepository | not) and (.headRefName | startswith("nightaudit/"))) | .number')"
  for number in $numbers; do
    act gh pr close "$number" --repo "$1"
  done
  refs="$(git -C "$2" ls-remote origin 'refs/heads/nightaudit/*' | cut -f2)"
  for ref in $refs; do
    act git -C "$2" push -q origin --delete "$ref"
  done
}

# A merge needs every check of a pull request to pass, and those of upstream cannot on a fork.
disable_other_workflows() { # <fork>
  local rows id path
  rows="$(gh workflow list --repo "$1" --all --limit 1000 --json id,path,state \
    --jq '.[] | select(.state == "active" and .path != ".github/workflows/'"$workflow"'") | "\(.id) \(.path)"')"
  while read -r id path; do
    [[ -n "$id" ]] || continue
    log "workflow $id is $path"
    act gh workflow disable "$id" --repo "$1"
  done <<<"$rows"
}

# Old commits can bring workflows that were not on `main` before.
disable_new_workflows() { # <fork>
  [[ "$mode" == dry-run ]] || disable_other_workflows "$1"
}

move_into() { # <path> <directory>
  act mkdir -p "$2"
  act mv "$1" "$2/"
}

archive_local_state() { # <dir>
  local target entry
  target="$1/.nightaudit-archive/$(date +%Y-%m-%dT%H%M%S)"
  [[ ! -e "$1/reports" ]] || move_into "$1/reports" "$target"
  for entry in "$1"/.nightaudit/* "$1"/.nightaudit/.[!.]*; do
    # A pattern without a match stays as it is. The tools are large and belong to no run.
    [[ -e "$entry" && "${entry##*/}" != tools ]] || continue
    move_into "$entry" "$target/.nightaudit"
  done
}

append_line() { # <file> <line>
  mkdir -p "$(dirname -- "$1")"
  # The last line of the file may have no line break.
  [[ ! -s "$1" || -z "$(tail -c 1 "$1")" ]] || printf '\n' >>"$1"
  printf '%s\n' "$2" >>"$1"
}

reset_checkout() { # <dir>
  local refs ref line
  archive_local_state "$1"
  act git -C "$1" worktree prune
  act git -C "$1" checkout -q -B main origin/main
  # Not `git branch -D`: it refuses when a kill left a locked worktree behind.
  refs="$(git -C "$1" for-each-ref --format='%(refname)' refs/heads/nightaudit/)"
  for ref in $refs; do
    act git -C "$1" update-ref -d "$ref"
  done
  for line in .nightaudit/ .nightaudit-archive/ reports/; do
    grep -qxF -- "$line" "$1/.git/info/exclude" 2>/dev/null || act append_line "$1/.git/info/exclude" "$line"
  done
}

# The newest analysis has to be the one of this commit: after a retake, older ones name it too.
wait_for_analysis() { # <sonar key> <sha>
  local analysed="" tries=0
  while [[ $tries -lt 40 ]]; do
    analysed="$(sonar GET "project_analyses/search?project=$1&ps=1" | jq -r '.analyses[0].revision // ""' || true)"
    [[ "$analysed" != "$2" ]] || return 0
    tries=$((tries + 1))
    sleep "$poll"
  done
  die "SonarQube has no analysis of $2 in $1"
}

wait_until_ready() { # <fork> <sonar key> <earlier run>
  if [[ "$mode" == dry-run ]]; then
    printf 'would wait: for CI and the SonarQube analysis of %s\n' "$new_head"
    return
  fi
  log "waiting for CI on $new_head"
  local ci
  ci="$(wait_for_ci "$1" "$new_head" "$3")"
  [[ "$ci" == success* ]] || die "CI of $1 did not pass: $ci"
  log "waiting for the analysis in $2"
  wait_for_analysis "$2" "$new_head"
}

reset_fork() { # <upstream> <base>
  local name="${1#*/}" old earlier=""
  local fork="$owner/$name" dir="$forks_dir/$name" key="${SONAR_ORGANIZATION}_$name"
  log "== $fork"
  check_start "$1" "$fork" "$dir" "$2"
  choose_new_head "$dir" "$key" "$2"
  # Archived and leased is the same commit, so a push by someone else in between stops the script.
  old="$(git -C "$dir" rev-parse origin/main)"
  if [[ "$old" != "$new_head" ]]; then
    act git -C "$dir" push -q origin "$old:refs/heads/archive-$(date +%Y-%m-%d)-${old:0:7}"
  fi
  remove_fix_branches "$fork" "$dir"
  disable_other_workflows "$fork"
  if [[ "$old" != "$new_head" ]]; then
    # After a retake, GitHub also has the CI run of the last time for this commit.
    [[ "$mode" == dry-run ]] || earlier="$(newest_run "$fork" "$new_head")"
    act git -C "$dir" push -q --force-with-lease="main:$old" origin "$new_head:refs/heads/main"
  fi
  disable_new_workflows "$fork"
  reset_checkout "$dir"
  wait_until_ready "$fork" "$key" "${earlier#* }"
  # Once more, because GitHub can list the workflows of a push late.
  disable_new_workflows "$fork"
  printf '\n%s: start the first command, then the second in another terminal:\n' "$fork"
  printf '  cd %q && node %q run --hours 8\n' "$dir" "$root/src/cli/index.ts"
  printf '  cd %q && node %q replay --upstream upstream/main --from %s --count <n>\n\n' "$dir" "$root/src/cli/index.ts" "$2"
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --yes | --dry-run)
      [[ -z "$mode" ]] || usage
      mode="${1#--}" ;;
    --only)
      case "${2:-}" in
        ufo | humanize | pathe) only="$2" ;;
        *) usage ;;
      esac
      shift ;;
    *) usage ;;
  esac
  shift
done
[[ -n "$mode" ]] || usage

check_environment
wanted() { [[ -z "$only" || "$only" == "$1" ]]; }
! wanted ufo || reset_fork unjs/ufo "$ufo_base"
! wanted humanize || reset_fork python-humanize/humanize "$humanize_base"
! wanted pathe || reset_fork unjs/pathe "$pathe_base"
