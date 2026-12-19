#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SRC="$ROOT/shared/palette.js"
BOX="$ROOT/extension/bocchi-box@is-suzart"

if [[ ! -f "$SRC" ]]; then
  echo "Missing canonical palette module: $SRC" >&2
  exit 1
fi

if [[ -d "$BOX" ]]; then
  cp -f "$SRC" "$BOX/palette.js"
  mkdir -p "$BOX/bento"
  for component in "$ROOT"/shared/bento/components/shell/*.js; do
    cp -f "$component" "$BOX/bento/"
  done
fi
