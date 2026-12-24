#!/usr/bin/env sh
set -eu
DIR="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
cd "$DIR"
if ! command -v node >/dev/null 2>&1; then
  echo "需要 Node.js 22 或更新版本。" >&2
  exit 1
fi
if [ ! -f "$DIR/node_modules/markdown-it/package.json" ]; then
  echo "缺少项目依赖，请先运行 npm ci 或解压离线依赖包。" >&2
  exit 1
fi
exec node "$DIR/scripts/launcher.mjs" start --background --open "$@"
