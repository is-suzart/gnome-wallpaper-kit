"""Dynamic OKLCH theme integrations for non-GTK desktop apps (Ptyxis, Alacritty, Discord/Vencord, btop, Editor, ytm-rs)."""

import json
import os
from pathlib import Path
import shutil
import subprocess

from gi.repository import GLib

from palette_colors import oklch_to_hex, rgb, rgb_to_oklch

DEFAULT_INTEGRATIONS = {
    "ptyxis": False,
    "alacritty": False,
    "discord": False,
    "btop": False,
    "editor": False,
    "ytm_rs": False,
}

EDITOR_DIRS = (
    ("Antigravity IDE", Path.home() / ".config/Antigravity/User"),
    ("VS Code", Path.home() / ".config/Code/User"),
    ("Code - OSS", Path.home() / ".config/Code - OSS/User"),
    ("VSCodium", Path.home() / ".config/VSCodium/User"),
)

DISCORD_THEME_DIRS = (
    Path.home() / ".var/app/com.discordapp.Discord/config/Vencord/themes",
    Path.home() / ".config/Vencord/themes",
    Path.home() / ".config/vesktop/themes",
    Path.home() / ".config/Equicord/themes",
)

MANAGED_EDITOR_KEYS = (
    "titleBar.activeBackground",
    "titleBar.activeForeground",
    "titleBar.inactiveBackground",
    "titleBar.border",
    "activityBar.background",
    "activityBar.foreground",
    "activityBar.activeBorder",
    "activityBarBadge.background",
    "activityBarBadge.foreground",
    "sideBar.background",
    "sideBar.border",
    "sideBarSectionHeader.background",
    "editor.background",
    "editorGroupHeader.tabsBackground",
    "tab.activeBackground",
    "tab.activeBorderTop",
    "tab.inactiveBackground",
    "statusBar.background",
    "statusBar.foreground",
    "statusBar.border",
    "panel.background",
    "panel.border",
    "focusBorder",
    "button.background",
    "button.foreground",
    "list.activeSelectionBackground",
    "list.hoverBackground",
)


def normalize_integrations(raw=None):
    cfg = dict(DEFAULT_INTEGRATIONS)
    if isinstance(raw, dict):
        for key in DEFAULT_INTEGRATIONS:
            if isinstance(raw.get(key), bool):
                cfg[key] = raw[key]
    return cfg


def _atomic_write(path, text):
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(f".{path.name}.tmp")
    tmp.write_text(text)
    tmp.replace(path)


def detect_apps():
    """Return dict describing availability of each supported external app."""
    discord_dirs = [d for d in DISCORD_THEME_DIRS if d.parent.is_dir()]
    editor_dirs = [(name, d) for name, d in EDITOR_DIRS if d.is_dir()]
    ytm_dir = Path(GLib.get_user_data_dir()) / "ytm-rs"
    return {
        "ptyxis": shutil.which("ptyxis") is not None or (Path(GLib.get_user_data_dir()) / "org.gnome.Ptyxis").is_dir(),
        "alacritty": shutil.which("alacritty") is not None,
        "discord": bool(discord_dirs),
        "btop": shutil.which("btop") is not None,
        "editor": bool(editor_dirs),
        "ytm_rs": shutil.which("ytm-rs") is not None or ytm_dir.is_dir(),
        "editor_names": [name for name, _ in editor_dirs],
        "discord_count": len(discord_dirs),
    }


def build_terminal_ansi(colors, secondary_hex, oled=False):
    """Build a legible 16-color OKLCH terminal palette harmonized with the wallpaper."""
    bg = colors["23272f"] if oled else colors["292e38"]
    surface = colors["2b303b"] if oled else colors["313744"]
    elevated = colors["404859"]
    accent = colors["83b9b8"]
    secondary = secondary_hex or accent
    fg = "edf1f7"
    _, acc_c, acc_h = rgb_to_oklch(*rgb(accent))
    ansi_c = max(0.085, min(0.145, acc_c * 1.15))
    bright_c = min(0.165, ansi_c * 1.15)

    # Harmonize semantic ANSI hues subtly while preserving red/green/yellow/blue/magenta/cyan readability.
    c0 = surface
    c1 = oklch_to_hex(0.71, ansi_c, 22.0)    # red
    c2 = oklch_to_hex(0.76, ansi_c, 145.0)   # green
    c3 = oklch_to_hex(0.82, ansi_c, 85.0)    # yellow
    c4 = accent                              # blue/primary
    c5 = secondary                           # magenta/secondary
    c6 = oklch_to_hex(0.78, ansi_c, (acc_h + 30.0) % 360.0)  # cyan/analogous
    c7 = "d8dee9"
    c8 = elevated
    c9 = oklch_to_hex(0.77, bright_c, 22.0)
    c10 = oklch_to_hex(0.82, bright_c, 145.0)
    c11 = oklch_to_hex(0.87, bright_c, 85.0)
    c12 = oklch_to_hex(0.83, bright_c, acc_h)
    _, sec_c, sec_h = rgb_to_oklch(*rgb(secondary))
    c13 = oklch_to_hex(0.84, max(bright_c, sec_c), sec_h)
    c14 = oklch_to_hex(0.84, bright_c, (acc_h + 30.0) % 360.0)
    c15 = "f8fafc"
    return {
        "bg": bg, "surface": surface, "elevated": elevated, "fg": fg,
        "cursor": accent, "accent": accent, "secondary": secondary,
        "ansi": [c0, c1, c2, c3, c4, c5, c6, c7, c8, c9, c10, c11, c12, c13, c14, c15],
    }


def _dconf_read(path):
    res = subprocess.run(["dconf", "read", path], capture_output=True, text=True, check=False)
    return res.stdout.strip() if res.returncode == 0 else ""


def _dconf_write(path, value):
    subprocess.run(["dconf", "write", path, value], check=False, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


def _sync_ptyxis(term, enabled):
    pal_dir = Path(GLib.get_user_data_dir()) / "org.gnome.Ptyxis/palettes"
    pal_file = pal_dir / "bocchi-material.palette"
    uuid = _dconf_read("/org/gnome/Ptyxis/default-profile-uuid").strip("'")
    if not enabled:
        if uuid and _dconf_read(f"/org/gnome/Ptyxis/Profiles/{uuid}/palette").strip("'") == "bocchi-material":
            _dconf_write(f"/org/gnome/Ptyxis/Profiles/{uuid}/palette", "'nord'")
        return
    ansi = term["ansi"]
    lines = [
        "[Palette]",
        "Name=Bocchi Material",
        "Primary=true",
        "",
        "[Dark]",
        f"Foreground=#{term['fg']}",
        f"Background=#{term['bg']}",
        f"Cursor=#{term['cursor']}",
        f"TitlebarBackground=#{term['surface']}",
        f"TitlebarForeground=#{term['fg']}",
    ]
    for idx, col in enumerate(ansi):
        lines.append(f"Color{idx}=#{col}")
    lines.extend([
        "",
        "[Light]",
        "Foreground=#242933",
        "Background=#f5f7fa",
        f"Cursor=#{term['accent']}",
    ])
    for idx, col in enumerate(ansi):
        lines.append(f"Color{idx}=#{col}")
    _atomic_write(pal_file, "\n".join(lines) + "\n")
    if uuid:
        key = f"/org/gnome/Ptyxis/Profiles/{uuid}/palette"
        # Toggle cleanly so running Ptyxis windows pick up updated colors immediately.
        if _dconf_read(key).strip("'") == "bocchi-material":
            _dconf_write(key, "'nord'")
        _dconf_write(key, "'bocchi-material'")


def _sync_alacritty(term, enabled):
    cfg_dir = Path(GLib.get_user_config_dir()) / "alacritty"
    theme_file = cfg_dir / "bocchi-material.toml"
    main_file = cfg_dir / "alacritty.toml"
    if not enabled:
        return
    ansi = term["ansi"]
    toml = (
        "# Managed by Bocchi Material (OKLCH)\n"
        "[colors.primary]\n"
        f'background = "#{term["bg"]}"\n'
        f'foreground = "#{term["fg"]}"\n\n'
        "[colors.cursor]\n"
        f'text = "#{term["bg"]}"\n'
        f'cursor = "#{term["cursor"]}"\n\n'
        "[colors.normal]\n"
        f'black   = "#{ansi[0]}"\n'
        f'red     = "#{ansi[1]}"\n'
        f'green   = "#{ansi[2]}"\n'
        f'yellow  = "#{ansi[3]}"\n'
        f'blue    = "#{ansi[4]}"\n'
        f'magenta = "#{ansi[5]}"\n'
        f'cyan    = "#{ansi[6]}"\n'
        f'white   = "#{ansi[7]}"\n\n'
        "[colors.bright]\n"
        f'black   = "#{ansi[8]}"\n'
        f'red     = "#{ansi[9]}"\n'
        f'green   = "#{ansi[10]}"\n'
        f'yellow  = "#{ansi[11]}"\n'
        f'blue    = "#{ansi[12]}"\n'
        f'magenta = "#{ansi[13]}"\n'
        f'cyan    = "#{ansi[14]}"\n'
        f'white   = "#{ansi[15]}"\n'
    )
    _atomic_write(theme_file, toml)
    if not main_file.is_file():
        _atomic_write(main_file, f'general.import = ["{theme_file}"]\n')
    else:
        existing = main_file.read_text()
        if "bocchi-material.toml" not in existing:
            _atomic_write(main_file, f'general.import = ["{theme_file}"]\n' + existing)


def _sync_discord(colors, secondary_hex, enabled):
    accent = colors["83b9b8"]
    accent_hover = colors["62a7a5"]
    secondary = secondary_hex or accent
    bg = colors["313744"]
    bar = colors["292e38"]
    deep = colors["23272f"]
    elev = colors["404859"]

    css = (
        "/**\n"
        " * @name Bocchi Material (OKLCH)\n"
        " * @description Dynamic OKLCH wallpaper palette managed by Bocchi Tweaks\n"
        " * @version 1.0\n"
        " */\n\n"
        ":root, .theme-dark {\n"
        f"  --background-primary: #{bg};\n"
        f"  --background-secondary: #{bar};\n"
        f"  --background-secondary-alt: #{deep};\n"
        f"  --background-tertiary: #{deep};\n"
        f"  --background-floating: #{elev};\n"
        f"  --background-accent: #{accent};\n"
        f"  --bg-base-primary: #{bg};\n"
        f"  --bg-base-secondary: #{bar};\n"
        f"  --bg-base-tertiary: #{deep};\n"
        f"  --bg-surface-overlay: #{elev};\n"
        f"  --channeltextarea-background: #{elev};\n"
        f"  --brand-500: #{accent};\n"
        f"  --brand-560: #{accent_hover};\n"
        f"  --brand-experiment: #{accent};\n"
        f"  --brand-experiment-560: #{accent_hover};\n"
        f"  --text-link: #{accent};\n"
        f"  --mention-foreground: #{secondary};\n"
        "}\n"
    )
    for directory in DISCORD_THEME_DIRS:
        if not directory.parent.is_dir():
            continue
        target = directory / "bocchi-material.theme.css"
        if enabled:
            directory.mkdir(parents=True, exist_ok=True)
            _atomic_write(target, css)
        elif target.is_file():
            target.unlink(missing_ok=True)


def _sync_btop(term, enabled):
    cfg_dir = Path(GLib.get_user_config_dir()) / "btop"
    theme_file = cfg_dir / "themes" / "bocchi-material.theme"
    conf_file = cfg_dir / "btop.conf"
    if not enabled:
        return
    ansi = term["ansi"]
    content = (
        "# Bocchi Material (OKLCH)\n"
        f'theme[main_bg]="#{term["bg"]}"\n'
        f'theme[main_fg]="#{term["fg"]}"\n'
        f'theme[title]="#{term["accent"]}"\n'
        f'theme[hi_fg]="#{term["secondary"]}"\n'
        f'theme[selected_bg]="#{term["elevated"]}"\n'
        f'theme[selected_fg]="#{term["accent"]}"\n'
        f'theme[inactive_fg]="#{ansi[8]}"\n'
        f'theme[graph_text]="#{term["fg"]}"\n'
        f'theme[meter_bg]="#{term["surface"]}"\n'
        f'theme[proc_misc]="#{term["secondary"]}"\n'
        f'theme[cpu_box]="#{term["accent"]}"\n'
        f'theme[mem_box]="#{term["secondary"]}"\n'
        f'theme[net_box]="#{ansi[6]}"\n'
        f'theme[proc_box]="#{term["accent"]}"\n'
        f'theme[div_line]="#{term["elevated"]}"\n'
        f'theme[temp_start]="#{ansi[2]}"\n'
        f'theme[temp_mid]="#{ansi[3]}"\n'
        f'theme[temp_end]="#{ansi[1]}"\n'
        f'theme[cpu_start]="#{term["accent"]}"\n'
        f'theme[cpu_mid]="#{ansi[6]}"\n'
        f'theme[cpu_end]="#{term["secondary"]}"\n'
        f'theme[free_start]="#{ansi[2]}"\n'
        f'theme[free_mid]="#{term["accent"]}"\n'
        f'theme[free_end]="#{ansi[6]}"\n'
        f'theme[cached_start]="#{ansi[6]}"\n'
        f'theme[cached_mid]="#{term["accent"]}"\n'
        f'theme[cached_end]="#{term["secondary"]}"\n'
        f'theme[available_start]="#{term["accent"]}"\n'
        f'theme[available_mid]="#{ansi[3]}"\n'
        f'theme[available_end]="#{term["secondary"]}"\n'
        f'theme[used_start]="#{term["secondary"]}"\n'
        f'theme[used_mid]="#{ansi[3]}"\n'
        f'theme[used_end]="#{ansi[1]}"\n'
        f'theme[download_start]="#{term["accent"]}"\n'
        f'theme[download_mid]="#{ansi[6]}"\n'
        f'theme[download_end]="#{ansi[2]}"\n'
        f'theme[upload_start]="#{term["secondary"]}"\n'
        f'theme[upload_mid]="#{ansi[3]}"\n'
        f'theme[upload_end]="#{ansi[1]}"\n'
    )
    _atomic_write(theme_file, content)
    theme_line = f'color_theme = "{theme_file}"'
    if conf_file.is_file():
        lines = conf_file.read_text().splitlines()
        replaced = False
        for i, line in enumerate(lines):
            if line.strip().startswith("color_theme"):
                lines[i] = theme_line
                replaced = True
                break
        if not replaced:
            lines.append(theme_line)
        _atomic_write(conf_file, "\n".join(lines) + "\n")
    else:
        _atomic_write(conf_file, theme_line + "\n")


def _sync_editor(colors, secondary_hex, enabled):
    bg = "#" + colors["313744"]
    bar = "#" + colors["292e38"]
    deep = "#" + colors["23272f"]
    elev = "#" + colors["404859"]
    accent = "#" + colors["83b9b8"]
    secondary = "#" + (secondary_hex or colors["83b9b8"])
    border = "#" + colors["464b57"]

    palette_map = {
        "titleBar.activeBackground": bar,
        "titleBar.activeForeground": "#edf1f7",
        "titleBar.inactiveBackground": deep,
        "titleBar.border": border,
        "activityBar.background": deep,
        "activityBar.foreground": accent,
        "activityBar.activeBorder": accent,
        "activityBarBadge.background": secondary,
        "activityBarBadge.foreground": "#111419",
        "sideBar.background": bar,
        "sideBar.border": border,
        "sideBarSectionHeader.background": bg,
        "editor.background": bg,
        "editorGroupHeader.tabsBackground": deep,
        "tab.activeBackground": bg,
        "tab.activeBorderTop": accent,
        "tab.inactiveBackground": bar,
        "statusBar.background": bar,
        "statusBar.foreground": "#edf1f7",
        "statusBar.border": border,
        "panel.background": bar,
        "panel.border": border,
        "focusBorder": accent,
        "button.background": accent,
        "button.foreground": "#111419",
        "list.activeSelectionBackground": elev,
        "list.hoverBackground": elev,
    }

    for _name, user_dir in EDITOR_DIRS:
        if not user_dir.is_dir():
            continue
        settings_path = user_dir / "settings.json"
        data = {}
        if settings_path.is_file():
            try:
                data = json.loads(settings_path.read_text())
                if not isinstance(data, dict):
                    continue
            except (OSError, json.JSONDecodeError):
                # Do not risk corrupting JSONC with comments.
                continue
        custom = data.get("workbench.colorCustomizations")
        if not isinstance(custom, dict):
            custom = {}
        if enabled:
            custom.update(palette_map)
            data["workbench.colorCustomizations"] = custom
        else:
            changed = False
            for k in MANAGED_EDITOR_KEYS:
                if k in custom:
                    custom.pop(k, None)
                    changed = True
            if not changed:
                continue
            if custom:
                data["workbench.colorCustomizations"] = custom
            else:
                data.pop("workbench.colorCustomizations", None)
        _atomic_write(settings_path, json.dumps(data, indent=4) + "\n")


def _sync_ytm_rs(colors, light, enabled):
    data_dir = Path(GLib.get_user_data_dir()) / "ytm-rs"
    theme_file = data_dir / "theme.conf"
    marker = "# Managed by Bocchi Material (OKLCH)"
    if not enabled:
        if theme_file.is_file():
            try:
                if theme_file.read_text().startswith(marker):
                    theme_file.unlink(missing_ok=True)
            except OSError:
                pass
        return
    if not (data_dir.is_dir() or shutil.which("ytm-rs")):
        return

    if light:
        accent = colors["63a6a5"]
        background = colors["f3f4f6"]
        surface = colors["f9fafb"]
        menu = colors["f9fafb"]
        text = "1b2028"
        text_dim = "5a6474"
        text_faint = "8a94a4"
    else:
        accent = colors["83b9b8"]
        background = colors["23272f"]
        surface = colors["313744"]
        menu = colors["292e38"]
        text = "f2f4f8"
        text_dim = "aeb6c4"
        text_faint = "778091"

    conf = (
        f"{marker}\n"
        "# ytm-rs live-reloads this file within ~2s (Settings -> Appearance -> Accent colour -> From file).\n"
        f"accent = #{accent}\n"
        f"text = #{text}\n"
        f"text-dim = #{text_dim}\n"
        f"text-faint = #{text_faint}\n"
        f"background = #{background}\n"
        f"surface = #{surface}\n"
        f"menu = #{menu}\n"
    )
    _atomic_write(theme_file, conf)


def sync_integrations(colors, shell_pal, style):
    """Apply enabled external app themes cleanly and silently."""
    cfg = normalize_integrations(style.get("integrations") if isinstance(style, dict) else None)
    secondary = shell_pal.get("c89dbf", colors["83b9b8"])
    light = isinstance(style, dict) and style.get("polarity") == "light"
    oled = isinstance(style, dict) and (style.get("polarity") == "oled" or style.get("surface") == "oled")
    term = build_terminal_ansi(colors, secondary, oled=oled)

    try:
        _sync_ptyxis(term, cfg["ptyxis"])
    except Exception:
        pass
    try:
        _sync_alacritty(term, cfg["alacritty"])
    except Exception:
        pass
    try:
        _sync_discord(colors, secondary, cfg["discord"])
    except Exception:
        pass
    try:
        _sync_btop(term, cfg["btop"])
    except Exception:
        pass
    try:
        _sync_editor(colors, secondary, cfg["editor"])
    except Exception:
        pass
    try:
        _sync_ytm_rs(colors, light, cfg["ytm_rs"])
    except Exception:
        pass
