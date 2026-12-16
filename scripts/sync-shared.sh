#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SRC="$ROOT/shared/palette.js"

if [[ ! -f "$SRC" ]]; then
  echo "Missing canonical palette module: $SRC" >&2
  exit 1
fi

TARGETS=(
  "$ROOT/extension/bocchi-island@is-suzart/palette.js"
  "$ROOT/extension/nandomo-clipboard@is-suzart/palette.js"
  "$ROOT/extension/wallpaper-carousel@alicerce.local/palette.js"
)

for dst in "${TARGETS[@]}"; do
  if [[ -d "$(dirname "$dst")" ]]; then
    cp -f "$SRC" "$dst"
  fi
done
