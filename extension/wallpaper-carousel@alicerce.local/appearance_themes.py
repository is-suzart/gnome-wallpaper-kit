"""Discover installed GNOME themes and show the actual Xcursor pointer."""

import configparser
import ctypes as C
from pathlib import Path
import sys

from gi.repository import GLib


THEME_TYPES = ("cursor-theme", "icon-theme", "gtk-theme", "shell")
POINTERS = ("left_ptr", "default", "arrow")
GTK_DIRS = ("gtk-2.0/gtkrc", "gtk-3.0/gtk.css", "gtk-4.0/gtk.css")


def index_theme(path):
    index = configparser.ConfigParser(interpolation=None, strict=False)
    try:
        index.read(path / "index.theme", encoding="utf-8")
    except (OSError, ValueError, configparser.Error):
        return configparser.ConfigParser()
    return index


def inherited_themes(path):
    parents = index_theme(path).get("Icon Theme", "Inherits", fallback="")
    return [name.strip() for name in parents.replace(";", ",").split(",") if name.strip()]


def theme_types(path):
    types = []
    cursors = path / "cursors"
    try:
        if any(file.is_file() for file in cursors.iterdir()):
            types.append("cursor-theme")
    except OSError:
        pass

    index = index_theme(path)
    if any(index.get("Icon Theme", key, fallback="").strip()
           for key in ("Directories", "ScaledDirectories")):
        types.append("icon-theme")

    if any((path / file).is_file() for file in GTK_DIRS):
        types.append("gtk-theme")
    if (path / "gnome-shell/gnome-shell.css").is_file():
        types.append("shell")
    return types


def discover_themes():
    themes = {key: {} for key in THEME_TYPES}
    home = Path.home()
    roots = [home / ".icons", home / ".themes"]
    for directory in (GLib.get_user_data_dir(), *GLib.get_system_data_dirs()):
        roots.extend(Path(directory) / kind for kind in ("icons", "themes"))
    for root in dict.fromkeys(roots):
        children = []
        try:
            for path in root.iterdir():
                if not path.is_dir() or path.name.startswith((".", "Bocchi-GDM-")):
                    continue
                types = theme_types(path)
                if not types:
                    children.append(path)
                for key in types:
                    themes[key].setdefault(path.name, path)
        except OSError:
            continue
        # Cursor aliases such as `default` can consist solely of index.theme.
        for path in children:
            if inherited_themes(path) and path.name == "default":
                themes["cursor-theme"].setdefault(path.name, path)
    return themes


class XcursorImage(C.Structure):
    _fields_ = [
        (name, C.c_uint32)
        for name in ("version", "size", "width", "height", "xhot", "yhot", "delay")
    ] + [("pixels", C.POINTER(C.c_uint32))]


def cursor_preview(path, size, themes, seen=None):
    from gi.repository import Gdk

    if path is None:
        return None, None
    if seen is None:
        seen = set()
    if path in seen:
        return None, None
    seen.add(path)
    try:
        lib = C.CDLL("libXcursor.so.1")
    except OSError:
        return None, None
    lib.XcursorFilenameLoadImage.argtypes = [C.c_char_p, C.c_int]
    lib.XcursorFilenameLoadImage.restype = C.POINTER(XcursorImage)
    lib.XcursorImageDestroy.argtypes = [C.POINTER(XcursorImage)]
    lib.XcursorImageDestroy.restype = None

    for name in POINTERS:
        image = lib.XcursorFilenameLoadImage(bytes(path / "cursors" / name), size)
        if not image:
            continue
        try:
            frame = image.contents
            if not (0 < frame.width <= 512 and 0 < frame.height <= 512):
                continue
            pixels = GLib.Bytes.new(C.string_at(frame.pixels, 4 * frame.width * frame.height))
            fmt = (Gdk.MemoryFormat.B8G8R8A8_PREMULTIPLIED if sys.byteorder == "little"
                   else Gdk.MemoryFormat.A8R8G8B8_PREMULTIPLIED)
            texture = Gdk.MemoryTexture.new(frame.width, frame.height, fmt, pixels, 4 * frame.width)
            cursor = Gdk.Cursor.new_from_texture(texture, frame.xhot, frame.yhot, None)
            return texture, cursor
        finally:
            lib.XcursorImageDestroy(image)
    for name in inherited_themes(path):
        texture, cursor = cursor_preview(themes.get(name), size, themes, seen)
        if texture is not None:
            return texture, cursor
    return None, None
