"""Opt-in Flatpak access to the Bocchi GTK loader and its theme assets."""

import fcntl
import json
import os
from pathlib import Path
import shutil

from gi.repository import GLib


def override_file():
    data_home = Path(GLib.get_user_data_dir())
    installation = Path(os.environ.get("FLATPAK_USER_DIR", data_home / "flatpak"))
    return installation / "overrides/global"


def state_file():
    return Path(GLib.get_user_config_dir()) / "wallpaper-carousel/flatpak-theme.json"


def read_state():
    file = state_file()
    return json.loads(file.read_text()) if file.is_file() else {}


def permission_path(entry):
    return entry.lstrip("!").removesuffix(":ro").removesuffix(":rw").removesuffix(":create")


def load_overrides(file):
    keyfile = GLib.KeyFile()
    if file.is_file():
        keyfile.load_from_file(str(file), GLib.KeyFileFlags.KEEP_COMMENTS |
                               GLib.KeyFileFlags.KEEP_TRANSLATIONS)
    try:
        filesystems = keyfile.get_string_list("Context", "filesystems")
    except GLib.Error as error:
        if not (error.matches(GLib.key_file_error_quark(), GLib.KeyFileError.KEY_NOT_FOUND)
                or error.matches(GLib.key_file_error_quark(), GLib.KeyFileError.GROUP_NOT_FOUND)):
            raise
        filesystems = []
    return keyfile, filesystems


def write_text(path, contents):
    path.parent.mkdir(parents=True, exist_ok=True)
    GLib.file_set_contents_full(str(path), contents.encode(), GLib.FileSetContentsFlags.CONSISTENT, 0o600)


def theme_paths():
    data_home = Path(GLib.get_user_data_dir())
    state = Path(GLib.get_user_state_dir()) / "wallpaper-carousel-palette/current"
    gtk3 = data_home / "themes/Graphite-Round-teal-Dark-nord/gtk-3.0"
    gtk4 = data_home / "themes/Graphite-Round-teal-nord/gtk-4.0"
    # GTK 3 also searches ~/.themes, which remains addressable when a sandbox
    # sets XDG_DATA_HOME to its app-specific directory.
    alias = Path.home() / ".themes/Bocchi-Material/gtk-3.0"
    return gtk3, gtk4, state, alias


def set_flatpak_theme(enabled):
    marker = state_file()
    marker.parent.mkdir(parents=True, exist_ok=True)
    with marker.with_suffix(".lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        _change_flatpak_theme(enabled, marker)


def _change_flatpak_theme(enabled, marker):
    if enabled and shutil.which("flatpak") is None:
        raise RuntimeError("O Flatpak não está instalado.")
    owned = read_state()
    override = override_file()
    keyfile, existing = load_overrides(override)
    gtk3, gtk4, state, alias = theme_paths()
    created_alias = False
    if enabled:
        loader = Path(GLib.get_user_config_dir()) / "gtk-4.0/gtk.css"
        assets = (gtk3 / "gtk.css", gtk4 / "gtk.css", state / "palette.css", state / "gtk-overrides.css")
        if not loader.is_file() or "/* temas-gtk4: inicio */" not in loader.read_text() or not all(
                file.is_file() for file in assets):
            raise RuntimeError("Aplique o Bocchi Material na sessão antes de ativar o tema nos Flatpaks.")
        permissions = [
            "xdg-config/gtk-4.0:ro",
            f"{gtk3}:ro",
            f"{gtk4}:ro",
            f"{state / 'palette.css'}:ro",
            f"{state / 'gtk-overrides.css'}:ro",
            "~/.themes/Bocchi-Material/gtk-3.0:ro",
        ]
        already_defined = {permission_path(entry) for entry in existing}
        required_paths = {permission_path(entry) for entry in permissions}
        if any(entry.startswith("!") and permission_path(entry) in required_paths for entry in existing):
            raise RuntimeError("Há um bloqueio para arquivos do tema nos overrides do Flatpak.")
        added = [entry for entry in permissions if permission_path(entry) not in already_defined]
        if alias.is_symlink() or alias.exists():
            if alias.resolve() != gtk3.resolve():
                raise RuntimeError("Já existe outro tema GTK 3 no caminho reservado ao Bocchi.")
        else:
            alias.parent.mkdir(parents=True, exist_ok=True)
            alias.symlink_to(gtk3, target_is_directory=True)
            created_alias = True
        updated = [*existing, *added]
    else:
        added = []
        updated = [entry for entry in existing if entry not in owned.get("added", ())]

    try:
        if enabled:
            write_text(marker, json.dumps({
                "added": list(dict.fromkeys([*owned.get("added", ()), *added])),
                "created_alias": created_alias or owned.get("created_alias", False),
            }) + "\n")
        if updated != existing:
            if updated:
                keyfile.set_string_list("Context", "filesystems", updated)
            else:
                keyfile.remove_key("Context", "filesystems")
            write_text(override, keyfile.to_data()[0])
    except (OSError, GLib.Error):
        if enabled:
            if owned:
                write_text(marker, json.dumps(owned) + "\n")
            else:
                marker.unlink(missing_ok=True)
            if created_alias:
                alias.unlink(missing_ok=True)
        raise

    if not enabled and owned:
        if owned.get("created_alias") and alias.is_symlink() and alias.readlink() == gtk3:
            alias.unlink()
        marker.unlink()
