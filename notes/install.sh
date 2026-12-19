#!/usr/bin/env bash
set -euo pipefail

root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
uuid=bocchi-box@is-suzart
data_dir=${XDG_DATA_HOME:-"$HOME/.local/share"}
bin_dir="$HOME/.local/bin"
case ${1:-} in
    ''|--no-enable) ;;
    *) printf 'Uso: %s [--no-enable]\n' "$0" >&2; exit 2 ;;
esac

build_dir=${CARGO_TARGET_DIR:-"$root/notes/target"}
build_dir=$(realpath -m -- "$build_dir")
cargo build --locked --manifest-path "$root/notes/Cargo.toml" --target-dir "$build_dir"
if [[ -d "$root/extension/$uuid" ]]; then
    mkdir -p "$data_dir/gnome-shell/extensions"
    rm -rf "${data_dir:?}/gnome-shell/extensions/$uuid"
    cp -a "$root/extension/$uuid" "$data_dir/gnome-shell/extensions/$uuid"
    glib-compile-schemas --strict "$data_dir/gnome-shell/extensions/$uuid/schemas"
fi
install -Dm755 "$build_dir/debug/bocchi-notes" "$bin_dir/bocchi-notes"
install -Dm644 "$root/notes/com.bocchi.Notes.desktop" "$data_dir/applications/com.bocchi.Notes.desktop"
install -Dm644 "$root/notes/com.bocchi.Notes.svg" "$data_dir/icons/hicolor/scalable/apps/com.bocchi.Notes.svg"
if ! command -v bocchi-notes >/dev/null; then
    # The launcher may be used before the session picks up ~/.local/bin in PATH.
    desktop_exec=${bin_dir//\\/\\\\}
    desktop_exec=${desktop_exec//\"/\\\"}
    sed -i 's|^Exec=.*|Exec="'"$desktop_exec"'/bocchi-notes"|' "$data_dir/applications/com.bocchi.Notes.desktop"
fi
update-desktop-database "$data_dir/applications" 2>/dev/null || true
gtk-update-icon-cache -f -t "$data_dir/icons/hicolor" 2>/dev/null || true

if [[ ${1:-} != --no-enable ]]; then
    if ! gnome-extensions enable "$uuid"; then
        python3 - "$uuid" <<'PY'
import sys
from gi.repository import Gio

settings = Gio.Settings.new("org.gnome.shell")
enabled = settings.get_strv("enabled-extensions")
if sys.argv[1] not in enabled:
    settings.set_strv("enabled-extensions", [*enabled, sys.argv[1]])
    Gio.Settings.sync()
PY
        printf 'O atalho será ativado no próximo login do GNOME.\n'
    fi
fi
printf 'Ryo instalado. Abra pelo menu ou pressione Super+Shift+N.\n'
