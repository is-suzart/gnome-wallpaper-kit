"""Publish Graphite's GTK/Shell palette, WhiteSur folders, and Tiling Shell border."""

import argparse
import fcntl
import hashlib
import json
import math
import os
import re
from pathlib import Path
import shutil
import signal
import subprocess
import sys
import tempfile
import time

import gi

gi.require_version("GdkPixbuf", "2.0")
from gi.repository import GdkPixbuf, Gio, GLib, GLibUnix

from app_integrations import sync_integrations
from appearance_themes import discover_themes, index_theme, inherited_themes
from day_night import apply_period_wallpaper, current_period, effective_style, normalize_schedule
from palette_colors import (
    folder_colors, graphite_colors, gtk_overrides_css, load_style, palette_css, parameterize,
    oklch_to_hex, recolor_folder, recolor_shell_css, recolor_shell_svg, rgb, rgb_to_oklch,
    seed_swatch_hexes, select_wallpaper_seeds, shell_colors, style_config_path,
    wallpaper_seed_candidates, wallpaper_seeds,
)

OWNER_FILE = ".wallpaper-carousel-owner"
OWNER_ID = "wallpaper-carousel@alicerce.local/palette-v1\n"
BASE_ICONS = "WhiteSur-Graphite-Teal"
DYNAMIC_ICONS = "Bocchi-Icons"
LEGACY_DYNAMIC_ICONS = ("WhiteSur-Graphite-Wallpaper",)
BASE_SHELL = "Graphite-Multicolor-teal-Dark-nord"
DYNAMIC_THEME = "Bocchi-Material"
DYNAMIC_SHELL = DYNAMIC_THEME
LEGACY_DYNAMIC_THEMES = ("Graphite-Round-teal-Dark-nord", "Graphite-Multicolor-Wallpaper")
INTERFACE = "org.gnome.desktop.interface"
BACKGROUND = "org.gnome.desktop.background"
USER_THEME_EXT = (
    "user-theme@gnome-shell-extensions.gcampax.github.com",
    "org.gnome.shell.extensions.user-theme",
)
TILING_SHELL_EXT = (
    "tilingshell@ferrarodomenico.com",
    "org.gnome.shell.extensions.tilingshell",
)
BLUR_PANEL_EXT = (
    "blur-my-shell@aunetx",
    "org.gnome.shell.extensions.blur-my-shell.panel",
)
CAROUSEL_EXT = (
    "bocchi-box@is-suzart",
    "org.gnome.shell.extensions.wallpaper-carousel",
)
GDM_INSTALLED = Path("/var/lib/wallpaper-carousel/installed")
GDM_THEME_DIR = Path("/var/lib/wallpaper-carousel/theme")
GDM_BG_RE = re.compile(r'background-image:\s*url\(["\']?background\.png["\']?\)\s*;')
GTK_STYLES = (
    ("Graphite-Round-teal-Dark-nord", "gtk-3.0"),
    ("Graphite-Round-teal-nord", "gtk-4.0"),
)


def extension_settings(data_home, uuid, schema_id):
    for base in (data_home, Path("/usr/share")):
        schema_dir = base / "gnome-shell/extensions" / uuid / "schemas"
        if not schema_dir.is_dir():
            continue
        source = Gio.SettingsSchemaSource.new_from_directory(
            str(schema_dir), Gio.SettingsSchemaSource.get_default(), False
        )
        schema = source.lookup(schema_id, True)
        if schema is not None:
            return Gio.Settings.new_full(schema, None, None)
    return None


def owned(directory):
    marker = directory / OWNER_FILE
    return (not directory.is_symlink() and directory.is_dir()
            and not marker.is_symlink() and marker.is_file()
            and marker.read_text() == OWNER_ID)


def claim(directory):
    if owned(directory):
        return
    directory.mkdir(mode=0o755)
    (directory / OWNER_FILE).write_text(OWNER_ID)


def replace_contents(path, text):
    mode = path.stat().st_mode & 0o777
    with tempfile.NamedTemporaryFile(mode="w", dir=path.parent, delete=False) as stream:
        temp = Path(stream.name)
        try:
            stream.write(text)
            stream.flush()
            os.fchmod(stream.fileno(), mode)
            temp.replace(path)
        finally:
            temp.unlink(missing_ok=True)


def install_css(data_home, palette):
    uri = palette.as_uri()
    import_line = f'@import url("{uri}");\n'
    changes = {}
    for name, toolkit in GTK_STYLES:
        for css_name in ("gtk.css", "gtk-dark.css"):
            path = data_home / "themes" / name / toolkit / css_name
            if path.is_symlink():
                raise ValueError(f"CSS personalizado com link simbólico: {path}")
            content = path.read_text()
            if content.startswith(import_line):
                continue
            if "@wc_" in content:
                # Portable rewrite when the base theme was installed from another home path.
                first, _, rest = content.partition("\n")
                if first.startswith('@import url("') and "wallpaper-carousel-palette/current/palette.css" in first:
                    changes[path] = (content, import_line + rest)
                    continue
                raise ValueError(f"O CSS já aponta para outra paleta: {path}")
            updated = parameterize(content, uri)
            if "@wc_" not in updated:
                raise ValueError(f"A paleta original não foi encontrada em {path}")
            changes[path] = (content, updated)

    updated_paths = []
    try:
        for path, (_, content) in changes.items():
            replace_contents(path, content)
            updated_paths.append(path)
    except (OSError, ValueError):
        for path in reversed(updated_paths):
            replace_contents(path, changes[path][0])
        raise


def install_gtk4_loader(data_home, state, enabled=True):
    config_home = Path(GLib.get_user_config_dir())
    gtk4_dir = config_home / "gtk-4.0"
    gtk4_css = gtk4_dir / "gtk.css"
    if not enabled:
        if gtk4_css.is_file():
            existing = gtk4_css.read_text()
            begin = existing.find("/* temas-gtk4: inicio */")
            end = existing.find("/* temas-gtk4: fim */", max(begin, 0))
            if begin >= 0 and end > begin:
                end += len("/* temas-gtk4: fim */")
                if existing[end:end + 1] == "\n":
                    end += 1
                replace_contents(gtk4_css, existing[:begin] + existing[end:])
        return
    gtk4_dir.mkdir(parents=True, exist_ok=True)
    theme_dir = data_home / "themes" / GTK_STYLES[1][0] / "gtk-4.0"
    light_uri = (theme_dir / "gtk.css").as_uri()
    dark_uri = (theme_dir / "gtk-dark.css").as_uri()
    overrides_uri = (state / "current/gtk-overrides.css").as_uri()
    managed = (
        "/* temas-gtk4: inicio */\n"
        f'@media (prefers-color-scheme: light) {{ @import url("{light_uri}"); @import url("{overrides_uri}"); }}\n'
        f'@media (prefers-color-scheme: dark) {{ @import url("{dark_uri}"); @import url("{overrides_uri}"); }}\n'
        "/* temas-gtk4: fim */\n"
    )
    if gtk4_css.is_file():
        existing = gtk4_css.read_text()
        start = existing.find("/* temas-gtk4: inicio */")
        end = existing.find("/* temas-gtk4: fim */")
        if start != -1 and end != -1:
            end += len("/* temas-gtk4: fim */")
            if end < len(existing) and existing[end] == "\n":
                end += 1
            updated = existing[:start] + managed + existing[end:]
            if updated != existing:
                replace_contents(gtk4_css, updated)
            return
        if existing.strip():
            replace_contents(gtk4_css, existing.rstrip() + "\n\n" + managed)
            return
    gtk4_css.write_text(managed)


def icon_base_theme(data_home, active):
    name = active.rstrip("/")
    if name == DYNAMIC_ICONS:
        parents = inherited_themes(data_home / "icons" / DYNAMIC_ICONS)
        name = next((parent for parent in parents if parent != DYNAMIC_ICONS), BASE_ICONS)
    if not name or name in LEGACY_DYNAMIC_ICONS or any(char in name for char in ",;\n\r/"):
        return BASE_ICONS
    return name


def install_icons(icon_dir, places, base):
    inherited = ",".join(dict.fromkeys((base, "hicolor")))
    index = (
        "[Icon Theme]\nName=Bocchi Material Icons\n"
        f"Inherits={inherited}\nExample=folder\nDirectories=places/scalable\n\n"
        "[places/scalable]\nSize=64\nContext=Places\nType=Scalable\nMinSize=16\nMaxSize=512\n"
    )
    target = icon_dir / "places"
    if not owned(icon_dir):
        if os.path.lexists(icon_dir):
            raise FileExistsError(f"O tema de ícones não pertence ao carrossel: {icon_dir}")
        with tempfile.TemporaryDirectory(prefix=".wallpaper-icon-", dir=icon_dir.parent) as temp:
            prepared = Path(temp) / "theme"
            claim(prepared)
            (prepared / "index.theme").write_text(index)
            (prepared / "places").symlink_to(places, target_is_directory=True)
            prepared.rename(icon_dir)
    if not target.is_symlink() or target.readlink() != places:
        raise ValueError(f"O tema de ícones aponta para outro diretório: {target}")

    index_file = icon_dir / "index.theme"
    if index_file.read_text() == index:
        return False
    replace_contents(index_file, index)
    return True


def install_shell_theme(theme_dir, shell_dir, data_home):
    target = theme_dir / "gnome-shell"
    gtk3_src = data_home / "themes" / GTK_STYLES[0][0] / "gtk-3.0"
    gtk4_src = data_home / "themes" / GTK_STYLES[1][0] / "gtk-4.0"
    if not owned(theme_dir):
        if os.path.lexists(theme_dir):
            raise FileExistsError(f"O tema Bocchi Material não pertence ao carrossel: {theme_dir}")
        with tempfile.TemporaryDirectory(prefix=".wallpaper-shell-", dir=theme_dir.parent) as temp:
            prepared = Path(temp) / "theme"
            claim(prepared)
            (prepared / "index.theme").write_text(
                "[Desktop Entry]\nType=X-GNOME-Metatheme\nName=Bocchi Material\n"
                "Comment=Dynamic OKLCH theme powered by Wallpaper Carousel & Bocchi Tweaks\n"
                "Encoding=UTF-8\n\n"
                "[X-GNOME-Metatheme]\n"
                f"GtkTheme={DYNAMIC_THEME}\n"
                f"IconTheme={DYNAMIC_ICONS}\n"
                "ButtonLayout=:minimize,maximize,close\n"
            )
            (prepared / "gnome-shell").symlink_to(shell_dir, target_is_directory=True)
            if gtk3_src.is_dir():
                (prepared / "gtk-3.0").symlink_to(gtk3_src, target_is_directory=True)
            if gtk4_src.is_dir():
                (prepared / "gtk-4.0").symlink_to(gtk4_src, target_is_directory=True)
            prepared.rename(theme_dir)
    if not target.is_symlink() or target.readlink() != shell_dir:
        raise ValueError(f"O tema do Shell aponta para outro diretório: {target}")
    if gtk3_src.is_dir() and not os.path.lexists(theme_dir / "gtk-3.0"):
        (theme_dir / "gtk-3.0").symlink_to(gtk3_src, target_is_directory=True)
    if gtk4_src.is_dir() and not os.path.lexists(theme_dir / "gtk-4.0"):
        (theme_dir / "gtk-4.0").symlink_to(gtk4_src, target_is_directory=True)


def render_workspace_thumb(image, assets_dir):
    if not image:
        return None
    try:
        pixbuf = GdkPixbuf.Pixbuf.new_from_file_at_scale(str(image), 640, 640, True)
        if pixbuf.get_has_alpha():
            ok, data = pixbuf.save_to_bufferv("png", [], [])
            ext = "png"
        else:
            ok, data = pixbuf.save_to_bufferv("jpeg", ["quality"], ["88"])
            ext = "jpg"
        if not ok or not data:
            return None
        digest = hashlib.sha256(data).hexdigest()[:12]
        name = f"workspace-thumb-{digest}.{ext}"
        assets_dir.mkdir(parents=True, exist_ok=True)
        (assets_dir / name).write_bytes(data)
        return f"assets/{name}"
    except Exception:
        return None


def render_shell(source, target, colors, style=None, wallpaper_image=None):
    target.mkdir(parents=True)
    assets_target = target / "assets"
    assets_target.mkdir(parents=True, exist_ok=True)
    thumb_rel = render_workspace_thumb(wallpaper_image, assets_target)
    css_source = source / "gnome-shell.css"
    (target / "gnome-shell.css").write_text(
        recolor_shell_css(css_source.read_text(), colors, style, workspace_thumb=thumb_rel)
    )
    for entry in sorted(source.iterdir()):
        if entry.name == "gnome-shell.css":
            continue
        if entry.name == "assets" and entry.is_dir():
            for asset in sorted(entry.iterdir()):
                if asset.suffix == ".svg" and not asset.is_symlink():
                    svg = asset.read_text()
                    recolored = recolor_shell_svg(svg, colors)
                    if recolored != svg:
                        (assets_target / asset.name).write_text(recolored)
                        continue
                (assets_target / asset.name).symlink_to(asset.resolve())
        elif entry.is_symlink():
            (target / entry.name).symlink_to(entry.readlink())
        else:
            (target / entry.name).symlink_to(entry.resolve())


def sync_gdm_shell_theme(shell_gen_dir, data_home):
    if (not GDM_INSTALLED.is_file() or GDM_THEME_DIR.is_symlink()
            or not GDM_THEME_DIR.is_dir() or not os.access(GDM_THEME_DIR, os.W_OK)):
        return
    css_dst = GDM_THEME_DIR / "gnome-shell.css"
    carousel = extension_settings(data_home, *CAROUSEL_EXT)
    if carousel is not None and not carousel.get_boolean("sync-gdm"):
        if css_dst.is_file() and not css_dst.is_symlink():
            css_dst.unlink(missing_ok=True)
        return
    user_theme = extension_settings(data_home, *USER_THEME_EXT)
    if user_theme is not None:
        active_shell = user_theme.get_string("name").rstrip("/")
        if active_shell and active_shell not in (DYNAMIC_SHELL, BASE_SHELL, *LEGACY_DYNAMIC_THEMES):
            return
    css_src = shell_gen_dir / "gnome-shell.css"
    if not css_src.is_file():
        return
    try:
        assets_src = shell_gen_dir / "assets"
        assets_dst = GDM_THEME_DIR / "assets"
        if assets_src.is_dir():
            if assets_dst.is_symlink():
                return
            assets_dst.mkdir(mode=0o755, exist_ok=True)
            os.chmod(assets_dst, 0o755)
            kept = set()
            for entry in sorted(assets_src.iterdir()):
                if entry.name.startswith("workspace-thumb-"):
                    continue
                resolved = entry.resolve()
                if not resolved.is_file():
                    continue
                data = resolved.read_bytes()
                target = assets_dst / entry.name
                kept.add(entry.name)
                if not target.is_file() or target.is_symlink() or target.read_bytes() != data:
                    with tempfile.NamedTemporaryFile(dir=assets_dst, prefix=".wc-", delete=False) as tmp:
                        tmp_path = Path(tmp.name)
                        try:
                            tmp.write(data)
                            tmp.flush()
                            os.fchmod(tmp.fileno(), 0o644)
                            tmp_path.replace(target)
                        finally:
                            tmp_path.unlink(missing_ok=True)
            for existing in assets_dst.iterdir():
                if existing.name not in kept and (existing.is_file() or existing.is_symlink()):
                    existing.unlink(missing_ok=True)
        css_text = GDM_BG_RE.sub("background-image: none;", css_src.read_text())
        css_bytes = css_text.encode("utf-8")
        if not css_dst.is_file() or css_dst.is_symlink() or css_dst.read_bytes() != css_bytes:
            with tempfile.NamedTemporaryFile(dir=GDM_THEME_DIR, prefix=".wc-", delete=False) as tmp:
                tmp_path = Path(tmp.name)
                try:
                    tmp.write(css_bytes)
                    tmp.flush()
                    os.fchmod(tmp.fileno(), 0o644)
                    tmp_path.replace(css_dst)
                finally:
                    tmp_path.unlink(missing_ok=True)
    except OSError as error:
        print(f"Aviso ao sincronizar tema do GDM: {error}", file=sys.stderr, flush=True)


def sync_blur_panel(data_home, style):
    bms = extension_settings(data_home, *BLUR_PANEL_EXT)
    if bms is None or style is None:
        return
    panel = style.get("panel", "pills")
    is_island = panel == "island"
    target_radius = 18 if is_island else 0
    if bms.get_int("corner-radius") != target_radius:
        bms.set_int("corner-radius", target_radius)
    if bms.get_int("rounded-corners") != 0:
        bms.set_int("rounded-corners", 0)
    # Keep Blur my Shell's proximity corner-squaring off: its window_proximity.js
    # checks `panel_top === monitor.y`, which misclassifies our floating island
    # (`margin-top: 6px`) as a bottom panel and squares corners whenever any
    # window exists on screen. modules/carousel/index.js manages island corners.
    if bms.props.settings_schema.has_key("no-corner-on-proximity"):
        if bms.get_boolean("no-corner-on-proximity"):
            bms.set_boolean("no-corner-on-proximity", False)
    if is_island:
        if not bms.get_boolean("override-background"):
            bms.set_boolean("override-background", True)
        if bms.get_int("style-panel") != 0:
            bms.set_int("style-panel", 0)
    Gio.Settings.sync()


def sync_window_frame(data_home, style):
    tiling = extension_settings(data_home, *TILING_SHELL_EXT)
    if tiling is None or style is None or "border_width" not in style:
        return tiling
    width = int(style["border_width"])
    outline = style.get("window_frame", "outline") == "outline" and width > 0
    if outline and tiling.get_uint("window-border-width") != width:
        tiling.set_uint("window-border-width", width)
    if tiling.get_boolean("enable-window-border") != outline:
        tiling.set_boolean("enable-window-border", outline)
    Gio.Settings.sync()
    return tiling


def sync_window_border(data_home, interface, colors, style=None):
    tiling = sync_window_frame(data_home, style)
    if tiling is None or not tiling.get_boolean("enable-window-border"):
        return
    if not tiling.get_boolean("window-use-custom-border-color"):
        return
    accent = colors["83b9b8"] if interface.get_string("color-scheme") == "prefer-dark" else colors["63a6a5"]
    target = f"#{accent}"
    if tiling.get_string("window-border-color").lower() != target.lower():
        tiling.set_string("window-border-color", target)
    Gio.Settings.sync()


def selected_wallpaper(background, interface):
    key = "picture-uri-dark" if interface.get_string("color-scheme") == "prefer-dark" else "picture-uri"
    uri = background.get_string(key)
    return Gio.File.new_for_uri(uri).get_path() if uri else None


def render_icons(source, target, colors):
    target.mkdir(parents=True)
    for path in sorted(source.glob("*.svg")):
        if path.is_symlink() or path.name.endswith("-symbolic.svg"):
            continue
        svg = path.read_text()
        recolored = recolor_folder(svg, colors)
        if recolored != svg:
            (target / path.name).write_text(recolored)

    # Aliases in WhiteSur must resolve to the recolored icon before inheritance.
    for path in source.glob("*.svg"):
        if not path.is_symlink() or path.name.endswith("-symbolic.svg"):
            continue
        resolved = path.resolve()
        if resolved.parent == source.resolve() and (target / resolved.name).is_file():
            (target / path.name).symlink_to(resolved.name)


# Match SVG paint literals without touching path data, fragment IDs, or URL references.
FOLDER_PAINT = re.compile(
    r"""((?:\b(?:fill|stroke|stop-color)\s*(?:=|:)\s*['"]?)#)([0-9a-f]{6}|[0-9a-f]{3})(?![0-9a-f])""",
    re.IGNORECASE,
)


def folder_paint(color):
    if len(color) == 3:
        color = "".join(channel * 2 for channel in color)
    return rgb_to_oklch(*rgb(color))


def folder_directories(base):
    index = index_theme(base)
    places = []
    for key in ("Directories", "ScaledDirectories"):
        for name in index.get("Icon Theme", key, fallback="").split(","):
            name = name.strip()
            if Path(name).is_absolute() or ".." in Path(name).parts:
                continue
            if index.get(name, "Context", fallback="") == "Places" and (base / name).is_dir():
                places.append(name)
    return sorted(dict.fromkeys(places), key=lambda name: (
        index.get(name, "Type", fallback="") != "Scalable",
        abs(index.getint(name, "Size", fallback=64) - 48),
    ))


def render_theme_folders(base, target, colors):
    target.mkdir(parents=True)
    target_l, target_c, target_h = folder_paint(colors["74aeac"])
    for directory in folder_directories(base):
        source = base / directory
        sample = source / "folder.svg"
        if not sample.is_file():
            continue
        paints = [folder_paint(match[2]) for match in FOLDER_PAINT.finditer(sample.read_text())]
        if not paints:
            continue
        base_l, base_c, base_h = max(paints, key=lambda paint: paint[1])
        if base_c < 0.025:
            continue

        def tint(match):
            light, chroma, hue = folder_paint(match[2])
            hue_distance = abs((hue - base_h + 180) % 360 - 180)
            if chroma < 0.025 or hue_distance > 40:
                return match[0]
            color = oklch_to_hex(target_l + light - base_l, target_c * chroma / base_c, target_h)
            return match[1] + color

        for path in sorted(source.glob("*.svg")):
            name = path.name
            if (name.endswith("-symbolic.svg") or not name.startswith(("folder", "user-"))
                    or (target / name).exists() or not path.is_file()):
                continue
            # Store rendered aliases by value so the generated theme is self-contained.
            svg = path.read_text()
            recolored = FOLDER_PAINT.sub(tint, svg)
            if recolored != svg:
                (target / name).write_text(recolored)
        if (target / "folder.svg").is_file():
            return True
    return False


def generation_at(current):
    if not os.path.lexists(current):
        return None
    if current.is_symlink():
        target = current.readlink()
        if len(target.parts) == 1 and target.name.startswith("generation-"):
            generation = current.parent / target
            if owned(generation):
                return generation
    raise ValueError(f"A paleta ativa não pertence ao carrossel: {current}")


def same_generation(first, second):
    if first is None or not (first / "palette.css").is_file():
        return False
    first_icons = first / "places/scalable"
    second_icons = second / "places/scalable"
    if (
        (first / "palette.css").read_bytes() != (second / "palette.css").read_bytes()
        or not first_icons.is_dir()
        or {path.name for path in first_icons.iterdir()} != {path.name for path in second_icons.iterdir()}
        or not all(
            (first_icons / path.name).is_file() and (first_icons / path.name).read_bytes() == path.read_bytes()
            for path in second_icons.iterdir()
        )
    ):
        return False
    second_shell = second / "gnome-shell/gnome-shell.css"
    if second_shell.is_file():
        first_shell = first / "gnome-shell/gnome-shell.css"
        if not first_shell.is_file() or first_shell.read_bytes() != second_shell.read_bytes():
            return False
    second_ovr = second / "gtk-overrides.css"
    if second_ovr.is_file():
        first_ovr = first / "gtk-overrides.css"
        if not first_ovr.is_file() or first_ovr.read_bytes() != second_ovr.read_bytes():
            return False
    second_seeds = second / "seeds.json"
    if second_seeds.is_file():
        first_seeds = first / "seeds.json"
        if not first_seeds.is_file() or first_seeds.read_bytes() != second_seeds.read_bytes():
            return False
    return True


def generate(image, data_home, state, *, current_wallpaper=None, interface=None):
    claim(state)
    with (state / "generate.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        return publish(image, data_home, state, current_wallpaper, interface)


def publish(image, data_home, state, current_wallpaper, interface):
    style = effective_style(load_style())
    candidates = wallpaper_seed_candidates(image, count=4)
    seed_index = int(style.get("seed_index", 0) or 0)
    seeds = select_wallpaper_seeds(candidates, seed_index=seed_index)
    swatches = seed_swatch_hexes(candidates)
    colors = graphite_colors(seeds, style)
    s_colors = shell_colors(seeds, style)
    current = state / "current"
    previous = generation_at(current)
    icon_base = data_home / "icons"
    icon_dir = icon_base / DYNAMIC_ICONS
    active_icons = interface.get_string("icon-theme") if interface is not None else DYNAMIC_ICONS
    base = icon_base_theme(data_home, active_icons)
    selected_path = None
    if base != BASE_ICONS:
        selected_path = discover_themes()["icon-theme"].get(base)
    source = icon_base / BASE_ICONS / "places/scalable"
    if not source.is_dir():
        raise FileNotFoundError(f"As pastas originais não foram encontradas: {source}")
    shell_source = data_home / "themes" / BASE_SHELL / "gnome-shell"
    shell_theme_dir = data_home / "themes" / DYNAMIC_SHELL
    generation = Path(tempfile.mkdtemp(prefix="generation-", dir=state))
    try:
        (generation / OWNER_FILE).write_text(OWNER_ID)
        (generation / "palette.css").write_text(palette_css(colors, secondary=s_colors.get("c89dbf")))
        (generation / "seeds.json").write_text(json.dumps({
            "image": str(image),
            "selected": seed_index if 0 <= seed_index < len(swatches) else 0,
            "swatches": swatches,
        }, indent=2) + "\n")
        (generation / "gtk-overrides.css").write_text(gtk_overrides_css(style))
        icon_output = generation / "places/scalable"
        folder_palette = folder_colors(seeds, style)
        if selected_path is None or not render_theme_folders(selected_path, icon_output, folder_palette):
            if icon_output.exists():
                shutil.rmtree(icon_output)
            render_icons(source, icon_output, folder_palette)
        if (shell_source / "gnome-shell.css").is_file():
            render_shell(shell_source, generation / "gnome-shell", s_colors, style, wallpaper_image=image)
        if current_wallpaper is not None and current_wallpaper() != image:
            return False
        if interface is not None and icon_base_theme(data_home, interface.get_string("icon-theme")) != base:
            return False
        inheritance_changed = install_icons(icon_dir, current / "places", base)
        if (generation / "gnome-shell/gnome-shell.css").is_file():
            install_shell_theme(shell_theme_dir, current / "gnome-shell", data_home)
            sync_gdm_shell_theme(generation / "gnome-shell", data_home)
        if interface is not None:
            sync_window_border(data_home, interface, colors, load_style())
            sync_blur_panel(data_home, style)
        sync_integrations(colors, s_colors, style)
        changed = not same_generation(previous, generation)
        if changed:
            incoming = generation / "activate"
            incoming.symlink_to(generation.name, target_is_directory=True)
            incoming.replace(current)
            os.utime(icon_dir)
            for old in state.glob("generation-*"):
                if old != generation and owned(old):
                    shutil.rmtree(old)
        activated = False
        if interface is not None and active_icons.rstrip("/") != DYNAMIC_ICONS:
            if interface.get_string("icon-theme") == active_icons:
                activated = interface.set_string("icon-theme", DYNAMIC_ICONS)
                Gio.Settings.sync()
        if not changed:
            return inheritance_changed or activated
    finally:
        if generation.exists() and generation_at(current) != generation:
            shutil.rmtree(generation)
    print(f"Paleta aplicada a {Path(image).name}: fundo #{colors['313744']}, "
          f"accent #{colors['83b9b8']}, secundária #{s_colors['c89dbf']} "
          f"({style['panel']}/{style['colors']}/{style['surface']}).", flush=True)
    return True


def refresh_desktop(interface, data_home, state=None):
    lock_file = (state / "refresh.lock") if state is not None else None
    lock_stream = lock_file.open("a") if lock_file is not None else None
    try:
        if lock_stream is not None:
            fcntl.flock(lock_stream, fcntl.LOCK_EX)
        motion = Gio.Settings.new("org.gnome.desktop.a11y.interface")
        temporary_motion = "no-preference" if motion.get_string("reduced-motion") == "reduce" else "reduce"
        changes = [(motion, "reduced-motion", temporary_motion, "no-preference")]
        # The trailing slash resolves to the same theme directory. GTK 3, the
        # icon caches, and user-theme see a new setting and reload without loading another theme.
        gtk_clean = interface.get_string("gtk-theme").rstrip("/")
        if gtk_clean in (DYNAMIC_THEME, GTK_STYLES[0][0]):
            changes.append((interface, "gtk-theme", gtk_clean + "/", gtk_clean))
        icon_clean = interface.get_string("icon-theme").rstrip("/")
        if icon_clean in (DYNAMIC_ICONS, *LEGACY_DYNAMIC_ICONS):
            changes.append((interface, "icon-theme", icon_clean + "/", icon_clean))
        user_theme = extension_settings(data_home, *USER_THEME_EXT)
        if user_theme is not None:
            shell_clean = user_theme.get_string("name").rstrip("/")
            if shell_clean in (DYNAMIC_SHELL, *LEGACY_DYNAMIC_THEMES):
                changes.append((user_theme, "name", shell_clean + "/", shell_clean))
        applied = []
        try:
            for settings, key, temporary, clean_restore in changes:
                original = settings.get_user_value(key)
                if settings.set_string(key, temporary):
                    applied.append((settings, key, original, temporary, clean_restore))
            if applied:
                Gio.Settings.sync()
                time.sleep(0.18)
        finally:
            # Always restore to a clean (non-slashed) name; respect external changes.
            for settings, key, original, temporary, clean_restore in reversed(applied):
                if settings.get_string(key) != temporary:
                    continue
                if clean_restore is not None:
                    settings.set_string(key, clean_restore)
                elif original is None:
                    settings.reset(key)
                else:
                    settings.set_value(key, original)
            Gio.Settings.sync()
    finally:
        if lock_stream is not None:
            lock_stream.close()


def palette_wait_ms(marker, image):
    try:
        fade = json.loads(marker.read_text())
        if Gio.File.new_for_uri(fade["uri"]).get_path() == image:
            return min(2600, max(0, math.ceil((fade["deadline"] - GLib.get_monotonic_time()) / 1000)))
    except (OSError, ValueError, KeyError, TypeError, OverflowError):
        pass
    return 0


def _sync_bocchi_greeter_async():
    """Mirror updated palette/wallpaper/scene to /var/lib/bocchi-greeter if installed."""
    target = Path("/var/lib/bocchi-greeter")
    if not (target.is_dir() and os.access(target, os.W_OK)):
        return
    for candidate in (
        Path("/usr/local/bin/bocchi-greeter-sync"),
        Path.home() / ".local/bin/bocchi-greeter-sync",
    ):
        if candidate.is_file() and os.access(candidate, os.X_OK):
            try:
                subprocess.Popen(
                    [str(candidate)],
                    stdout=subprocess.DEVNULL,
                    stderr=subprocess.DEVNULL,
                    start_new_session=True,
                )
            except OSError:
                pass
            return


def watch(data_home, state):
    background = Gio.Settings.new(BACKGROUND)
    interface = Gio.Settings.new(INTERFACE)
    loop = GLib.MainLoop()
    pending = 0
    latest = None
    fades = Path(GLib.get_user_runtime_dir()) / "wallpaper-carousel"
    fades.mkdir(mode=0o700, parents=True, exist_ok=True)
    fade_marker = fades / "wallpaper-fade.json"
    last_period = None
    ext_dir = Path(__file__).resolve().parent

    def read_wallpaper():
        return selected_wallpaper(background, interface)

    def check_schedule():
        nonlocal last_period
        try:
            sched = normalize_schedule(load_style().get("schedule"))
            if not sched["enabled"]:
                last_period = None
                return GLib.SOURCE_CONTINUE
            period = current_period(sched)
            if period != last_period:
                previous_period = last_period
                last_period = period
                if previous_period is not None:
                    wp_key = "night_wallpaper" if period == "night" else "day_wallpaper"
                    apply_period_wallpaper(sched.get(wp_key, ""), ext_dir)
                schedule()
        except Exception as error:
            print(f"Erro no agendador Dia/Noite: {error}", file=sys.stderr, flush=True)
        return GLib.SOURCE_CONTINUE

    def apply():
        nonlocal latest, pending
        pending = 0
        image = read_wallpaper()
        if not image:
            return GLib.SOURCE_REMOVE
        try:
            style_file = style_config_path()
            style_mtime = style_file.stat().st_mtime_ns if style_file.is_file() else 0
            sched = normalize_schedule(load_style().get("schedule"))
            period = current_period(sched) if sched["enabled"] else "off"
            icon_theme = interface.get_string("icon-theme").rstrip("/")
            gdm_sync = (carousel_settings.get_boolean("sync-gdm")
                        if carousel_settings is not None else False)
            gdm_ready = GDM_THEME_DIR.is_dir() and os.access(GDM_THEME_DIR, os.W_OK)
            revision = (image, Path(image).stat().st_mtime_ns, interface.get_string("color-scheme"),
                        style_mtime, period, icon_base_theme(data_home, icon_theme), gdm_sync, gdm_ready)
            if revision == latest and icon_theme == DYNAMIC_ICONS:
                return GLib.SOURCE_REMOVE
            wait = palette_wait_ms(fade_marker, image)
            if wait:
                pending = GLib.timeout_add(wait, apply)
                return GLib.SOURCE_REMOVE
            if generate(image, data_home, state, current_wallpaper=read_wallpaper, interface=interface):
                refresh_desktop(interface, data_home, state)
                _sync_bocchi_greeter_async()
            latest = revision
        except (OSError, ValueError, GLib.Error) as error:
            print(f"Erro ao atualizar a paleta: {error}", file=sys.stderr, flush=True)
        return GLib.SOURCE_REMOVE

    def schedule(*_):
        nonlocal pending
        if pending:
            GLib.source_remove(pending)
        pending = GLib.timeout_add(180, apply)

    def quit_loop():
        loop.quit()
        return GLib.SOURCE_REMOVE

    for key in ("picture-uri", "picture-uri-dark"):
        background.connect(f"changed::{key}", schedule)
    interface.connect("changed::color-scheme", schedule)
    interface.connect("changed::icon-theme", schedule)
    carousel_settings = extension_settings(data_home, *CAROUSEL_EXT)
    if carousel_settings is not None:
        carousel_settings.connect("changed::sync-gdm", schedule)
    style_dir = style_config_path().parent
    style_dir.mkdir(parents=True, exist_ok=True)
    style_monitor = Gio.File.new_for_path(str(style_dir)).monitor_directory(Gio.FileMonitorFlags.NONE, None)
    style_monitor.connect("changed", schedule)
    fade_monitor = Gio.File.new_for_path(str(fades)).monitor_directory(Gio.FileMonitorFlags.WATCH_MOVES, None)

    def fade_changed(_monitor, file, other, _event):
        if fade_marker.name in (file.get_basename(), other.get_basename() if other else None):
            schedule()

    fade_monitor.connect("changed", fade_changed)
    GLib.timeout_add_seconds(60, check_schedule)
    check_schedule()
    GLibUnix.signal_add(GLib.PRIORITY_DEFAULT, signal.SIGTERM, quit_loop)
    schedule()
    loop.run()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--install", action="store_true")
    mode.add_argument("--activate", action="store_true",
                      help="Gera e seleciona o tema GTK do Bocchi na sessão.")
    mode.add_argument("--watch", action="store_true")
    parser.add_argument("--activate-shell", action="store_true")
    parser.add_argument("--image", help="Imagem inicial, no lugar do wallpaper atual.")
    args = parser.parse_args()
    if args.activate_shell and not args.activate:
        parser.error("--activate-shell requer --activate.")
    data_home = Path(GLib.get_user_data_dir())
    state_home = Path(GLib.get_user_state_dir())
    state_home.mkdir(parents=True, exist_ok=True)
    state = state_home / "wallpaper-carousel-palette"
    if args.watch:
        watch(data_home, state)
        return
    interface = Gio.Settings.new(INTERFACE)
    image = args.image or selected_wallpaper(Gio.Settings.new(BACKGROUND), interface)
    if not image:
        parser.error("Sem imagem de wallpaper local.")
    generate(image, data_home, state, interface=interface)
    install_css(data_home, state / "current/palette.css")
    if args.activate or interface.get_string("gtk-theme").rstrip("/") in (GTK_STYLES[0][0], *LEGACY_DYNAMIC_THEMES):
        interface.set_string("gtk-theme", DYNAMIC_THEME)
        Gio.Settings.sync()
    install_gtk4_loader(data_home, state,
                        enabled=interface.get_string("gtk-theme").rstrip("/") == DYNAMIC_THEME)
    user_theme = extension_settings(data_home, *USER_THEME_EXT)
    if user_theme is not None and (args.activate_shell or user_theme.get_string("name").rstrip("/")
                                   in (BASE_SHELL, *LEGACY_DYNAMIC_THEMES)):
        user_theme.set_string("name", DYNAMIC_SHELL)
        Gio.Settings.sync()
    refresh_desktop(interface, data_home, state)


if __name__ == "__main__":
    main()
