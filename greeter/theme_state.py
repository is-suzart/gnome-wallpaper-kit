"""Shared palette, style, profile, weather, and session discovery for Bocchi Greeter."""

from __future__ import annotations

import configparser
import json
import os
import pwd
import re
from dataclasses import dataclass
from pathlib import Path

SYSTEM_STATE_DIR = Path("/var/lib/bocchi-greeter")
SESSION_DIRS = (
    Path("/usr/share/wayland-sessions"),
    Path("/usr/local/share/wayland-sessions"),
    Path("/usr/share/xsessions"),
)

DEFAULT_PALETTE = {
    "surface": "#212028",
    "card": "#292931",
    "card_alt": "#393943",
    "deep": "#1a1a21",
    "fg": "#fafafc",
    "muted": "#dadade",
    "accent": "#b0ade4",
    "accent_soft": "#6b689a",
    "secondary": "#90bce8",
}

WEEKDAYS_PT = ("Segunda", "Terça", "Quarta", "Quinta", "Sexta", "Sábado", "Domingo")
MONTHS_PT = (
    "", "Janeiro", "Fevereiro", "Março", "Abril", "Maio", "Junho",
    "Julho", "Agosto", "Setembro", "Outubro", "Novembro", "Dezembro",
)


@dataclass(frozen=True)
class SessionEntry:
    name: str
    command: str
    kind: str  # "wayland" | "x11"
    desktop_names: str = "GNOME"
    session_id: str = "gnome"


@dataclass
class GreeterState:
    username: str
    display_name: str
    avatar_path: Path | None
    wallpaper_path: Path | None
    palette: dict[str, str]
    surface_mode: str
    weather_text: str
    sessions: list[SessionEntry]


def hex_to_rgb(hex_str: str) -> tuple[float, float, float]:
    clean = (hex_str or "#b0ade4").strip().lstrip("#")
    if len(clean) == 3:
        clean = "".join(ch * 2 for ch in clean)
    if len(clean) != 6:
        return (0.69, 0.68, 0.89)
    try:
        r = int(clean[0:2], 16) / 255.0
        g = int(clean[2:4], 16) / 255.0
        b = int(clean[4:6], 16) / 255.0
        return (r, g, b)
    except ValueError:
        return (0.69, 0.68, 0.89)


def hex_to_rgba_css(hex_str: str, alpha: float) -> str:
    r, g, b = hex_to_rgb(hex_str)
    return f"rgba({int(round(r * 255))}, {int(round(g * 255))}, {int(round(b * 255))}, {alpha:.3f})"


def contrast_on_hex(hex_str: str) -> str:
    r, g, b = hex_to_rgb(hex_str)
    lum = 0.2126 * r + 0.7152 * g + 0.0722 * b
    return "#15161e" if lum > 0.45 else "#fafafc"


def _read_json(path: Path) -> dict | None:
    try:
        if path.is_file():
            return json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        pass
    return None


def _find_first_existing(candidates: list[Path]) -> Path | None:
    for p in candidates:
        try:
            if p.is_file():
                return p
        except OSError:
            continue
    return None


def load_palette(home: Path) -> dict[str, str]:
    pal = dict(DEFAULT_PALETTE)
    css_path = _find_first_existing([
        home / ".local/state/wallpaper-carousel-palette/current/palette.css",
        SYSTEM_STATE_DIR / "palette.css",
    ])
    if not css_path:
        return pal
    try:
        text = css_path.read_text(encoding="utf-8")
    except OSError:
        return pal

    mapping = {
        "wc_292e38": "surface",
        "wc_313744": "card",
        "wc_404859": "card_alt",
        "wc_23272f": "deep",
        "wc_f9fafb": "fg",
        "wc_d4dbe3": "muted",
        "wc_83b9b8": "accent",
        "wc_63a6a5": "accent_soft",
        "wc_secondary": "secondary",
    }
    for key, val in re.findall(r"@define-color\s+([a-zA-Z0-9_]+)\s+(#[0-9a-fA-F]{6})\s*;", text):
        if key in mapping:
            pal[mapping[key]] = val.lower()
    return pal


def load_style_mode(home: Path) -> str:
    for path in (
        home / ".config/wallpaper-carousel/style.json",
        SYSTEM_STATE_DIR / "style.json",
    ):
        data = _read_json(path)
        if data:
            mode = str(data.get("surface") or "glass").lower()
            if mode in ("glass", "oled", "solid"):
                return mode
    return "glass"


def load_wallpaper_path(home: Path) -> Path | None:
    for seeds_file in (
        home / ".local/state/wallpaper-carousel-palette/current/seeds.json",
        SYSTEM_STATE_DIR / "seeds.json",
    ):
        data = _read_json(seeds_file)
        img = data.get("image") if isinstance(data, dict) else None
        if img:
            p = Path(img)
            try:
                if p.is_file():
                    return p
            except OSError:
                pass
    for fallback in (
        SYSTEM_STATE_DIR / "wallpaper.png",
        Path("/var/lib/wallpaper-carousel/images/current.png"),
    ):
        try:
            if fallback.is_file():
                return fallback
        except OSError:
            continue
    return None


def load_weather_text(home: Path) -> str:
    data = None
    for candidate in (
        home / ".cache/bocchi-island/weather.json",
        SYSTEM_STATE_DIR / "weather.json",
    ):
        data = _read_json(candidate)
        if data:
            break
    if not data or not isinstance(data.get("current"), dict):
        return ""
    cur = data["current"]
    temp = cur.get("temp")
    if temp is None:
        return ""
    unit = data.get("unitSymbol") or "°C"
    city = (data.get("city") or "").strip()
    is_day = cur.get("isDay", True)
    icon = "☀" if is_day else "🌙"
    if city:
        return f"{icon} {temp}{unit} · {city}"
    return f"{icon} {temp}{unit}"


def load_user_identity(preferred_user: str | None = None) -> tuple[str, str, Path, Path | None]:
    sys_state = _read_json(SYSTEM_STATE_DIR / "state.json") or {}
    username = preferred_user or os.environ.get("USER") or ""
    if not username or username == "greeter":
        state_user = str(sys_state.get("username") or "").strip()
        if state_user and state_user != "greeter":
            username = state_user
    if not username or username == "greeter":
        # Pick the first regular human account (UID >= 1000) when running as greetd user.
        for entry in pwd.getpwall():
            if 1000 <= entry.pw_uid < 60000 and not entry.pw_shell.endswith(("nologin", "false")):
                username = entry.pw_name
                break
    try:
        pw = pwd.getpwnam(username)
        home = Path(pw.pw_dir)
        gecos = (pw.pw_gecos or "").split(",")[0].strip()
        display_name = gecos or str(sys_state.get("display_name") or "").strip() or username.capitalize()
    except KeyError:
        home = Path.home()
        display_name = str(sys_state.get("display_name") or "").strip() or username or "Usuário"

    avatar = _find_first_existing([
        Path(f"/var/lib/AccountsService/icons/{username}"),
        SYSTEM_STATE_DIR / "avatar.img",
        SYSTEM_STATE_DIR / f"avatar-{username}.png",
        home / ".face",
        home / ".face.icon",
    ])
    return username, display_name, home, avatar


def discover_sessions() -> list[SessionEntry]:
    sessions: list[SessionEntry] = []
    seen: set[str] = set()
    for directory in SESSION_DIRS:
        if not directory.is_dir():
            continue
        kind = "wayland" if "wayland" in directory.name else "x11"
        for desk in sorted(directory.glob("*.desktop")):
            cp = configparser.ConfigParser(interpolation=None)
            try:
                cp.read(desk, encoding="utf-8")
                if "Desktop Entry" not in cp:
                    continue
                sec = cp["Desktop Entry"]
                if sec.get("Hidden", "").lower() == "true" or sec.get("NoDisplay", "").lower() == "true":
                    continue
                name = sec.get("Name", desk.stem).strip()
                cmd = sec.get("Exec", "").strip()
                dnames = sec.get("DesktopNames", "").strip().rstrip(";").replace(";", ":")
                if not dnames:
                    dnames = "GNOME" if "gnome" in desk.stem.lower() else name
                if not cmd or name in seen:
                    continue
                seen.add(name)
                label = f"{name} (Wayland)" if kind == "wayland" and "wayland" not in name.lower() else name
                sessions.append(
                    SessionEntry(
                        name=label,
                        command=cmd,
                        kind=kind,
                        desktop_names=dnames,
                        session_id=desk.stem,
                    )
                )
            except Exception:
                continue

    if not sessions:
        sessions.append(SessionEntry(name="GNOME (Wayland)", command="gnome-session", kind="wayland"))
    return sessions


def load_greeter_state(preferred_user: str | None = None) -> GreeterState:
    username, display_name, home, avatar = load_user_identity(preferred_user)
    return GreeterState(
        username=username,
        display_name=display_name,
        avatar_path=avatar,
        wallpaper_path=load_wallpaper_path(home),
        palette=load_palette(home),
        surface_mode=load_style_mode(home),
        weather_text=load_weather_text(home),
        sessions=discover_sessions(),
    )
