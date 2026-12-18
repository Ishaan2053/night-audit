#!/usr/bin/env bash
# Runs the demo in the runner's temporary directory.
set -euo pipefail

node "$GITHUB_ACTION_PATH/src/cli/index.ts" demo --dir "$RUNNER_TEMP/nightaudit-demo"
