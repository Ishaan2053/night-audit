#!/usr/bin/env bash
# Installs Night Audit's dependencies in the action's directory from its lockfile, with the pnpm
# version named in its own package.json (not the caller's).
set -euo pipefail

cd "$GITHUB_ACTION_PATH"
version="$(node -p 'require("./package.json").packageManager.replace(/^pnpm@/, "")')"
npx --yes "pnpm@$version" install --frozen-lockfile --registry=https://registry.npmjs.org/
