#!/usr/bin/env sh
set -eu
DIR="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
if ! command -v node >/dev/null 2>&1; then
  echo "需要 Node.js 22 或更新版本。" >&2
  exit 1
fi
exec node "$DIR/scripts/launcher.mjs" stop "$@"
