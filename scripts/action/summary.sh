#!/usr/bin/env bash
# Appends the newest dated report of the demo to the job summary. Does nothing without one.
set -euo pipefail

dir="$RUNNER_TEMP/nightaudit-demo/clone/reports"
newest=""
if [[ -d $dir ]]; then
  for file in "$dir"/[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9].md; do
    # The glob expands in sorted order, so the last file is the newest date.
    if [[ -f $file ]]; then newest="$file"; fi
  done
fi

if [[ -z $newest ]]; then
  echo "No report in $dir."
  exit 0
fi
cat "$newest" >>"$GITHUB_STEP_SUMMARY"
