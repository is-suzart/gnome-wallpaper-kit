#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SRC="$ROOT/shared/palette.js"

if [[ ! -f "$SRC" ]]; then
  echo "Missing canonical palette module: $SRC" >&2
  exit 1
fi

TARGETS=(
  "$ROOT/extension/bocchi-audio@is-suzart/palette.js"
  "$ROOT/extension/bocchi-bt-battery@is-suzart/palette.js"
  "$ROOT/extension/bocchi-island@is-suzart/palette.js"
  "$ROOT/extension/bocchi-osd@is-suzart/palette.js"
  "$ROOT/extension/bocchi-switcher@is-suzart/palette.js"
  "$ROOT/extension/nandomo-clipboard@is-suzart/palette.js"
  "$ROOT/extension/wallpaper-carousel@alicerce.local/palette.js"
)

for dst in "${TARGETS[@]}"; do
  if [[ -d "$(dirname "$dst")" ]]; then
    cp -f "$SRC" "$dst"
  fi
done

# Extensions must be self-contained when copied into the GNOME extensions directory.
BENTO_TARGETS=(
  "$ROOT/extension/bocchi-bt-battery@is-suzart"
  "$ROOT/extension/bocchi-island@is-suzart"
  "$ROOT/extension/bocchi-osd@is-suzart"
  "$ROOT/extension/bocchi-switcher@is-suzart"
  "$ROOT/extension/nandomo-clipboard@is-suzart"
  "$ROOT/extension/wallpaper-carousel@alicerce.local"
)

for ext_dir in "${BENTO_TARGETS[@]}"; do
  if [[ -d "$ext_dir" ]]; then
    mkdir -p "$ext_dir/bento"
    for component in "$ROOT"/shared/bento/components/shell/*.js; do
      cp -f "$component" "$ext_dir/bento/"
    done
  fi
done
