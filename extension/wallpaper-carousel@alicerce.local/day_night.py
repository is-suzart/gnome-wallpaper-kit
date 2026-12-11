"""Day (Dark) / Night (OLED) schedule helpers for Bocchi Material."""

import datetime
import math
from pathlib import Path
import subprocess
import sys

from gi.repository import Gio, GLib

COLOR_SCHEMA = "org.gnome.settings-daemon.plugins.color"
BACKGROUND_SCHEMA = "org.gnome.desktop.background"

DEFAULT_SCHEDULE = {
    "enabled": False,
    "mode": "custom",       # custom | night-light
    "day_hour": 7,
    "day_minute": 0,
    "night_hour": 19,
    "night_minute": 0,
    "day_wallpaper": "",    # "" | "local:/path" | "workshop:<id>"
    "night_wallpaper": "",  # "" | "local:/path" | "workshop:<id>"
}


def normalize_schedule(raw=None):
    cfg = dict(DEFAULT_SCHEDULE)
    if not isinstance(raw, dict):
        return cfg
    if isinstance(raw.get("enabled"), bool):
        cfg["enabled"] = raw["enabled"]
    if raw.get("mode") in ("custom", "night-light"):
        cfg["mode"] = raw["mode"]
    for key, upper in (("day_hour", 23), ("night_hour", 23), ("day_minute", 59), ("night_minute", 59)):
        val = raw.get(key)
        if isinstance(val, int) and not isinstance(val, bool):
            cfg[key] = max(0, min(upper, val))
    for key in ("day_wallpaper", "night_wallpaper"):
        val = raw.get(key)
        if isinstance(val, str):
            cfg[key] = val.strip()
    return cfg


def _solar_sun_times_hours(lat_deg, lon_deg, now):
    """Approximate local sunrise/sunset hours using NOAA solar zenith formula."""
    if not (-66.0 <= lat_deg <= 66.0 and -180.0 <= lon_deg <= 180.0):
        return None
    day_of_year = now.timetuple().tm_yday
    tz_offset = now.utcoffset().total_seconds() / 3600.0 if now.utcoffset() else 0.0
    gamma = 2.0 * math.pi / 365.0 * (day_of_year - 1)
    decl = (
        0.006918
        - 0.399912 * math.cos(gamma)
        + 0.070257 * math.sin(gamma)
        - 0.006758 * math.cos(2 * gamma)
        + 0.000907 * math.sin(2 * gamma)
    )
    eqtime = 229.18 * (
        0.000075
        + 0.001868 * math.cos(gamma)
        - 0.032077 * math.sin(gamma)
        - 0.014615 * math.cos(2 * gamma)
        - 0.040849 * math.sin(2 * gamma)
    )
    lat = math.radians(lat_deg)
    cos_ha = (math.cos(math.radians(90.833)) / (math.cos(lat) * math.cos(decl))) - math.tan(lat) * math.tan(decl)
    if cos_ha < -1.0 or cos_ha > 1.0:
        return None
    ha_deg = math.degrees(math.acos(cos_ha))
    sunrise_min = 720.0 - 4.0 * (lon_deg + ha_deg) - eqtime + tz_offset * 60.0
    sunset_min = 720.0 - 4.0 * (lon_deg - ha_deg) - eqtime + tz_offset * 60.0
    return (sunrise_min / 60.0) % 24.0, (sunset_min / 60.0) % 24.0


def night_light_hours(now=None):
    """Return (day_start_hour_float, night_start_hour_float) from GNOME Night Light."""
    now = now or datetime.datetime.now().astimezone()
    try:
        source = Gio.SettingsSchemaSource.get_default()
        if source is None or source.lookup(COLOR_SCHEMA, True) is None:
            return 6.0, 20.0
        color = Gio.Settings.new(COLOR_SCHEMA)
        if color.get_boolean("night-light-schedule-automatic"):
            lat, lon = color.get_value("night-light-last-coordinates").unpack()
            solar = _solar_sun_times_hours(lat, lon, now)
            if solar is not None:
                return solar
        night_from = float(color.get_double("night-light-schedule-from")) % 24.0
        day_to = float(color.get_double("night-light-schedule-to")) % 24.0
        return day_to, night_from
    except Exception:
        return 6.0, 20.0


def current_period(schedule, now=None):
    """Return 'day' or 'night' according to schedule settings."""
    cfg = normalize_schedule(schedule)
    now = now or datetime.datetime.now().astimezone()
    current_min = now.hour * 60 + now.minute
    if cfg["mode"] == "night-light":
        day_h, night_h = night_light_hours(now)
        day_min = int(round(day_h * 60)) % 1440
        night_min = int(round(night_h * 60)) % 1440
    else:
        day_min = cfg["day_hour"] * 60 + cfg["day_minute"]
        night_min = cfg["night_hour"] * 60 + cfg["night_minute"]

    if day_min == night_min:
        return "day"
    if day_min < night_min:
        return "day" if day_min <= current_min < night_min else "night"
    return "night" if night_min <= current_min < day_min else "day"


def effective_style(style, now=None):
    """Resolve effective polarity/surface when Day (Dark) <-> Night (OLED) schedule is active."""
    resolved = dict(style)
    schedule = normalize_schedule(resolved.get("schedule"))
    if not schedule["enabled"]:
        return resolved
    period = current_period(schedule, now=now)
    if period == "night":
        resolved["polarity"] = "oled"
        resolved["surface"] = "oled"
    else:
        resolved["polarity"] = "dark"
        if resolved.get("surface") == "oled":
            resolved["surface"] = "glass"
    return resolved


def apply_period_wallpaper(target, ext_dir):
    """Apply an optional local or Workshop wallpaper for the newly entered period."""
    if not target:
        return False
    background = Gio.Settings.new(BACKGROUND_SCHEMA)
    if target.startswith("workshop:"):
        wid = target[len("workshop:"):].strip()
        if not wid.isdecimal():
            return False
        capture = Path(ext_dir) / "capture-workshop.py"
        wwe = Path.home() / ".local/bin/wwe"
        if not capture.is_file() or not wwe.is_file():
            return False
        res = subprocess.run([sys.executable, "-B", str(capture), wid], capture_output=True, text=True, check=False)
        if res.returncode != 0:
            return False
        import json
        info = json.loads(res.stdout)
        still_uri = Gio.File.new_for_path(info["path"]).get_uri()
        args = [str(wwe), "set", wid]
        if info.get("keepProperties"):
            args.append("--keep-properties")
        subprocess.run(args, check=False, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        background.set_string("picture-uri", still_uri)
        background.set_string("picture-uri-dark", still_uri)
        Gio.Settings.sync()
        return True

    raw_path = target[len("local:"):] if target.startswith("local:") else target
    path = Path(raw_path)
    if not path.is_file():
        return False
    uri = Gio.File.new_for_path(str(path)).get_uri()
    if background.get_string("picture-uri-dark") == uri and background.get_string("picture-uri") == uri:
        return False
    wwe = Path.home() / ".local/bin/wwe"
    if wwe.is_file():
        subprocess.run([str(wwe), "static"], check=False, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    background.set_string("picture-uri", uri)
    background.set_string("picture-uri-dark", uri)
    Gio.Settings.sync()
    return True
