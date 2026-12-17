#!/usr/bin/env bash
# Pull-the-plug drill: starts a run, kills it with `kill -9` during the Fixer stage, starts it again
# and checks in the ledger and on GitHub that nothing happened twice. Ends with a PASS/FAIL table.
#
#   scripts/pull-the-plug.sh                 on a temporary fixture, with a fake GitHub
#   scripts/pull-the-plug.sh --repo <dir>    on a real repository that has a commit to audit
set -euo pipefail

root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
exec node "$root/src/cli/index.ts" drill "$@"
