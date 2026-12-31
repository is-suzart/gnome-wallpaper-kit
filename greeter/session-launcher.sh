#!/usr/bin/env bash
# Launched by greetd via:
#   labwc -C /usr/local/share/bocchi-greeter/labwc -s /usr/local/libexec/bocchi-greeter-session
set -u
export XDG_CACHE_HOME="/tmp/bocchi-greeter-cache"
mkdir -p "$XDG_CACHE_HOME" 2>/dev/null || true
exec >/tmp/bocchi-greeter-session.log 2>&1

STATE_JSON="/var/lib/bocchi-greeter/state.json"
GREETER_BIN="/usr/local/bin/bocchi-greeter"
WE_BIN="/usr/bin/linux-wallpaperengine"
WE_PID=""

cleanup() {
  if [[ -n "$WE_PID" ]] && kill -0 "$WE_PID" 2>/dev/null; then
    kill "$WE_PID" 2>/dev/null || true
    for _ in 1 2 3 4 5; do
      kill -0 "$WE_PID" 2>/dev/null || break
      sleep 0.08
    done
    kill -9 "$WE_PID" 2>/dev/null || true
  fi
}
trap cleanup EXIT INT TERM

USE_TRANSPARENT=0

if [[ -r "$STATE_JSON" && -x "$WE_BIN" ]]; then
  readarray -t WE_INFO < <(python3 - "$STATE_JSON" <<'PY' 2>/dev/null
import json, sys
from pathlib import Path
try:
    d = json.loads(Path(sys.argv[1]).read_text(encoding="utf-8"))
    print(d.get("scene_dir", ""))
    print(d.get("assets_dir", ""))
    print(d.get("fps", 60))
    print(d.get("scaling", "fill"))
except Exception:
    pass
PY
  )
  SCENE_DIR="${WE_INFO[0]:-}"
  ASSETS_DIR="${WE_INFO[1]:-}"
  FPS="${WE_INFO[2]:-60}"
  SCALING="${WE_INFO[3]:-fill}"

  if [[ -n "$SCENE_DIR" && -d "$SCENE_DIR" && -n "$ASSETS_DIR" && -d "$ASSETS_DIR" ]]; then
    WE_ARGS=(
      --silent
      --no-audio-processing
      --noautomute
      --no-fullscreen-pause
      --fps "$FPS"
      --layer background
      --assets-dir "$ASSETS_DIR"
    )

    # Enumerate every connected DRM connector for native Wayland wlr-layer-shell
    FOUND_OUTPUT=0
    for status_file in /sys/class/drm/card*-*/status; do
      [[ -r "$status_file" ]] || continue
      if [[ "$(<"$status_file")" == "connected" ]]; then
        conn_dir="$(basename "$(dirname "$status_file")")"
        out_name="${conn_dir#card*-}"
        WE_ARGS+=(--screen-root "$out_name" --bg "$SCENE_DIR" --scaling "$SCALING")
        FOUND_OUTPUT=1
      fi
    done

    if [[ "$FOUND_OUTPUT" -eq 1 ]]; then
      "$WE_BIN" "${WE_ARGS[@]}" >/tmp/bocchi-greeter-we.log 2>&1 &
      WE_PID=$!

      # Wait briefly to verify Wallpaper Engine stays alive on Wayland layer-shell
      sleep 0.70
      if kill -0 "$WE_PID" 2>/dev/null; then
        USE_TRANSPARENT=1
      else
        WE_PID=""
      fi
    fi
  fi
fi

LAYER_PRELOAD=""
if [[ -f /usr/lib/libgtk4-layer-shell.so ]]; then
  LAYER_PRELOAD="/usr/lib/libgtk4-layer-shell.so"
fi

if [[ "$USE_TRANSPARENT" -eq 1 ]]; then
  env ${LAYER_PRELOAD:+LD_PRELOAD="$LAYER_PRELOAD"} "$GREETER_BIN" --transparent-bg --fullscreen
else
  env ${LAYER_PRELOAD:+LD_PRELOAD="$LAYER_PRELOAD"} "$GREETER_BIN" --fullscreen
fi
