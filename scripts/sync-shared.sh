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

# Extensions must be self-contained when copied into the GNOME extensions directory.
ISLAND="$ROOT/extension/bocchi-island@is-suzart"
if [[ -d "$ISLAND" ]]; then
  mkdir -p "$ISLAND/bento"
  for component in "$ROOT"/shared/bento/components/shell/*.js; do
    cp -f "$component" "$ISLAND/bento/"
  done
fi
