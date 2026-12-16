"""Wallpaper colors in OKLCH and composable style layers for Graphite + WhiteSur."""

import json
import math
from pathlib import Path
import re

import gi

gi.require_version("GdkPixbuf", "2.0")
from gi.repository import GdkPixbuf, GLib


# Literal colors in the Graphite Nord CSS and its translucent variants.
DARK_ACCENTS = ("83b9b8", "62a7a5", "628b8a")
LIGHT_ACCENTS = ("63a6a5", "4a7d7c", "4f8584")
DARK_SURFACES = ("313744", "404859", "2b303b", "4b5468", "292e38", "23272f", "464b57")
LIGHT_SURFACES = ("f9fafb", "f3f4f6", "d4dbe3")
SURFACES = DARK_SURFACES + LIGHT_SURFACES
FOLDERS = ("477e7c", "629b9a", "74aeac", "91c3c2")
SHELL_ACCENTS = (
    "569998", "689392", "72a1a0", "73b0af", "7db0af",
    "93c2c1", "9ac6c5", "9dc8c7", "a0cac9", "b5dedd", "c4dedd",
)
SHELL_SECONDARY = ("c89dbf", "b891b0", "a884a0")
SHELL_MULTICOLOR = ("a0c082", "dc98b1", "89a3c2", "d4878f", "dca493")
SHELL_SURFACES = (
    "434750", "353c4a", "556076", "2d323e", "424a5c", "515b70", "3a4150",
    "393e49", "343943", "343a47", "3f4655",
)

DEFAULT_STYLE = {
    "panel": "pills",            # pills | island | glass-bar | ghost
    "colors": "dual",            # dual | dual-pure | mono | soft | multicolor
    "intensity": "balanced",     # subtle | balanced | vibrant
    "polarity": "dark",          # dark | oled | light
    "surface": "glass",          # glass | oled | solid
    "gtk_sidebar": "bento",      # bento | clean | colorful
    "window_buttons": "graphite",# graphite | macos | accent | minimal
    "border_width": 2,           # 0 | 1 | 2 | 3
    "seed_index": 0,             # 0 (primary) | 1 | 2 | 3 (alternate wallpaper colors)
}

STYLE_CHOICES = {
    "panel": ("pills", "island", "glass-bar", "ghost"),
    "colors": ("dual", "dual-pure", "mono", "soft", "multicolor"),
    "intensity": ("subtle", "balanced", "vibrant"),
    "polarity": ("dark", "oled", "light"),
    "surface": ("glass", "oled", "solid"),
    "gtk_sidebar": ("bento", "clean", "colorful"),
    "window_buttons": ("graphite", "macos", "accent", "minimal"),
    "border_width": (0, 1, 2, 3),
    "seed_index": (0, 1, 2, 3),
}

CSS_COLOR = re.compile(
    r"#([0-9a-f]{6})(?![0-9a-f])|"
    r"\brgb(a?)\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*(?:,\s*([\d.]+))?\s*\)",
    re.IGNORECASE,
)
SVG_COLOR = re.compile(r"#(" + "|".join(FOLDERS) + r")(?![0-9a-f])", re.IGNORECASE)


def style_config_path():
    return Path(GLib.get_user_config_dir()) / "wallpaper-carousel" / "style.json"


def normalize_style(raw=None):
    from app_integrations import normalize_integrations
    from day_night import normalize_schedule

    merged = dict(DEFAULT_STYLE)
    if isinstance(raw, dict):
        for key, valid in STYLE_CHOICES.items():
            if key in raw and raw[key] in valid:
                merged[key] = raw[key]
        merged["schedule"] = normalize_schedule(raw.get("schedule"))
        merged["integrations"] = normalize_integrations(raw.get("integrations"))
    else:
        merged["schedule"] = normalize_schedule(None)
        merged["integrations"] = normalize_integrations(None)
    return merged


def load_style(path=None):
    target = Path(path) if path else style_config_path()
    try:
        if target.is_file():
            return normalize_style(json.loads(target.read_text()))
    except (OSError, json.JSONDecodeError):
        pass
    return dict(DEFAULT_STYLE)


def save_style(style, path=None):
    target = Path(path) if path else style_config_path()
    target.parent.mkdir(parents=True, exist_ok=True)
    clean = normalize_style(style)
    tmp = target.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(clean, indent=2) + "\n")
    tmp.replace(target)
    return clean


def rgb(value):
    return tuple(int(value[start:start + 2], 16) / 255 for start in (0, 2, 4))


def rgb_ints(value):
    return tuple(int(value[start:start + 2], 16) for start in (0, 2, 4))


def hex_color(color):
    return "".join(f"{round(max(0.0, min(1.0, channel)) * 255):02x}" for channel in color)


def _srgb_to_linear(channel):
    return channel / 12.92 if channel <= 0.04045 else ((channel + 0.055) / 1.055) ** 2.4


def _linear_to_srgb(channel):
    channel = max(0.0, min(1.0, channel))
    return 12.92 * channel if channel <= 0.0031308 else 1.055 * (channel ** (1 / 2.4)) - 0.055


def rgb_to_oklch(red, green, blue):
    rl, gl, bl = _srgb_to_linear(red), _srgb_to_linear(green), _srgb_to_linear(blue)
    l = math.cbrt(0.4122214708 * rl + 0.5363325363 * gl + 0.0514459929 * bl)
    m = math.cbrt(0.2119034982 * rl + 0.6806995451 * gl + 0.1073969566 * bl)
    s = math.cbrt(0.0883024619 * rl + 0.2817188376 * gl + 0.6299787005 * bl)
    lightness = 0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s
    a = 1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s
    b = 0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s
    return lightness, math.hypot(a, b), math.degrees(math.atan2(b, a)) % 360.0


def _oklch_to_linear_rgb(lightness, chroma, hue):
    angle = math.radians(hue)
    a, b = chroma * math.cos(angle), chroma * math.sin(angle)
    l_ = lightness + 0.3963377774 * a + 0.2158037573 * b
    m_ = lightness - 0.1055613458 * a - 0.0638541728 * b
    s_ = lightness - 0.0894841775 * a - 1.2914855480 * b
    l, m, s = l_ ** 3, m_ ** 3, s_ ** 3
    return (
        +4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
        -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
        -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s,
    )


def oklch_to_hex(lightness, chroma, hue):
    lightness = max(0.0, min(1.0, lightness))
    chroma = max(0.0, chroma)
    rl, gl, bl = _oklch_to_linear_rgb(lightness, chroma, hue)
    if min(rl, gl, bl) < 0.0 or max(rl, gl, bl) > 1.0:
        low, high = 0.0, chroma
        for _ in range(18):
            mid = (low + high) * 0.5
            tr, tg, tb = _oklch_to_linear_rgb(lightness, mid, hue)
            if min(tr, tg, tb) >= 0.0 and max(tr, tg, tb) <= 1.0:
                low = mid
            else:
                high = mid
        rl, gl, bl = _oklch_to_linear_rgb(lightness, low, hue)
    return hex_color((_linear_to_srgb(rl), _linear_to_srgb(gl), _linear_to_srgb(bl)))


def luminance(color):
    linear = [_srgb_to_linear(channel) for channel in color]
    return sum(channel * coefficient for channel, coefficient in zip(linear, (0.2126, 0.7152, 0.0722)))


def contrast(first, second):
    low, high = sorted((luminance(first), luminance(second)))
    return (high + 0.05) / (low + 0.05)


def wallpaper_seed_candidates(path, count=4):
    """Extract up to `count` distinct OKLCH (hue_deg, avg_chroma) candidates from an image.

    Index 0 is always the exact primary seed used by default.
    """
    image = GdkPixbuf.Pixbuf.new_from_file_at_scale(str(path), 144, 144, True)
    pixels = image.get_pixels()
    channels = image.get_n_channels()
    width, height = image.get_width(), image.get_height()
    n_bins = 72
    bins = [[0.0, 0.0, 0.0, 0.0, 0.0] for _ in range(n_bins)]
    for row in range(height):
        start = row * image.get_rowstride()
        for offset in range(start, start + channels * width, channels):
            if channels == 4 and pixels[offset + 3] < 192:
                continue
            lightness, chroma, hue = rgb_to_oklch(
                pixels[offset] / 255, pixels[offset + 1] / 255, pixels[offset + 2] / 255
            )
            if chroma < 0.04 or lightness < 0.14 or lightness > 0.96:
                continue
            l_weight = max(0.25, 1.0 - 0.65 * abs(lightness - 0.62))
            weight = (chroma ** 1.65) * l_weight
            angle = math.radians(hue)
            group = bins[int(hue / 360.0 * n_bins) % n_bins]
            group[0] += weight
            group[1] += weight * math.cos(angle)
            group[2] += weight * math.sin(angle)
            group[3] += chroma * weight
            group[4] += weight

    scored = []
    for index in range(n_bins):
        prev_b = bins[(index - 1) % n_bins]
        curr_b = bins[index]
        next_b = bins[(index + 1) % n_bins]
        score = prev_b[0] * 0.5 + curr_b[0] + next_b[0] * 0.5
        x = prev_b[1] * 0.5 + curr_b[1] + next_b[1] * 0.5
        y = prev_b[2] * 0.5 + curr_b[2] + next_b[2] * 0.5
        c_sum = prev_b[3] * 0.5 + curr_b[3] + next_b[3] * 0.5
        w_sum = prev_b[4] * 0.5 + curr_b[4] + next_b[4] * 0.5
        if w_sum > 0:
            hue = math.degrees(math.atan2(y, x)) % 360.0
            scored.append((score, hue, c_sum / w_sum))

    scored.sort(reverse=True)
    if not scored or scored[0][0] < width * height * 0.0003:
        return []

    top_score = scored[0][0]
    chosen = [(scored[0][1], scored[0][2])]

    def hue_dist(a, b):
        return abs((a - b + 180.0) % 360.0 - 180.0)

    # First pass: strong distinct wallpaper hues (>= 38 deg apart)
    for score, hue, avg_chroma in scored[1:]:
        if len(chosen) >= count:
            break
        if score >= top_score * 0.05 and all(hue_dist(hue, prev[0]) >= 38.0 for prev in chosen):
            chosen.append((hue, avg_chroma))

    # Second pass: softer threshold (>= 26 deg apart) if wallpaper has narrow hue range
    if len(chosen) < count:
        for score, hue, avg_chroma in scored[1:]:
            if len(chosen) >= count:
                break
            if all(hue_dist(hue, prev[0]) >= 26.0 for prev in chosen):
                chosen.append((hue, avg_chroma))

    # Final harmonious fallback if image is nearly monochromatic
    base_h, base_c = chosen[0]
    for shift in (45.0, 150.0, -60.0, 210.0):
        if len(chosen) >= count:
            break
        cand_h = (base_h + shift) % 360.0
        if all(hue_dist(cand_h, prev[0]) >= 28.0 for prev in chosen):
            chosen.append((cand_h, max(0.08, base_c * 0.88)))

    return chosen[:count]


def select_wallpaper_seeds(candidates, seed_index=0):
    """Pick (primary, secondary) from candidate seeds using `seed_index` (0 = default primary)."""
    if not candidates:
        return None
    idx = seed_index if isinstance(seed_index, int) and 0 <= seed_index < len(candidates) else 0
    primary = candidates[idx]
    secondary = None
    for i, cand in enumerate(candidates):
        if i == idx:
            continue
        diff = abs((cand[0] - primary[0] + 180.0) % 360.0 - 180.0)
        if diff >= 36.0:
            secondary = cand
            break
    if secondary is None:
        secondary = ((primary[0] + 45.0) % 360.0, primary[1] * 0.85)
    return primary, secondary


def seed_swatch_hexes(candidates):
    """Return vibrant preview hex strings (#RRGGBB) for each candidate seed."""
    return [
        "#" + oklch_to_hex(0.74, max(0.09, min(0.16, chroma * 1.05)), hue)
        for hue, chroma in candidates
    ]


def wallpaper_seeds(path, seed_index=0):
    """Extract (primary, secondary) OKLCH (hue_deg, avg_chroma) seeds from an image."""
    candidates = wallpaper_seed_candidates(path)
    return select_wallpaper_seeds(candidates, seed_index=seed_index)


def wallpaper_hue(path):
    seeds = wallpaper_seeds(path)
    return None if seeds is None else (seeds[0][0] / 360.0) % 1.0


def _normalize_seeds(seeds):
    if seeds is None:
        return None
    if isinstance(seeds, (int, float)):
        hue_deg = (float(seeds) * 360.0) % 360.0
        return (hue_deg, 0.12), ((hue_deg + 45.0) % 360.0, 0.10)
    return seeds


def _vibrancy(chroma):
    return max(0.0, min(1.0, (chroma - 0.05) / 0.16))


def _intensity_params(style):
    intensity = normalize_style(style)["intensity"]
    if intensity == "subtle":
        return (0.008, 0.010), (0.055, 0.035), (0.050, 0.032)
    if intensity == "vibrant":
        return (0.022, 0.022), (0.115, 0.065), (0.105, 0.055)
    return (0.014, 0.016), (0.075, 0.058), (0.070, 0.050)


def _is_oled(style):
    cfg = normalize_style(style)
    return cfg["polarity"] == "oled" or cfg["surface"] == "oled"


def _oklch_dark_surface(value, hue, surf_chroma, oled=False):
    orig_l = rgb_to_oklch(*rgb(value))[0]
    shift = 0.105 if oled else 0.052
    floor = 0.125 if oled else 0.18
    target_l = max(floor, orig_l - shift)
    scale = 0.85 + 0.35 * max(0.0, min(1.0, (target_l - floor) / 0.24))
    return oklch_to_hex(target_l, surf_chroma * scale, hue)


def _oklch_light_surface(value, hue, surf_chroma):
    orig_l = rgb_to_oklch(*rgb(value))[0]
    tint = surf_chroma * (0.22 if orig_l > 0.95 else 0.45)
    return oklch_to_hex(orig_l, tint, hue)


def _primary_dark_accent(hue, acc_chroma, background):
    lightness = 0.77
    color = oklch_to_hex(lightness, acc_chroma, hue)
    while contrast(rgb(color), rgb(background)) < 5.5 and lightness < 0.92:
        lightness += 0.015
        color = oklch_to_hex(lightness, acc_chroma, hue)
    return lightness, color


def _primary_light_accent(hue, acc_chroma, background):
    lightness = 0.54
    color = oklch_to_hex(lightness, acc_chroma, hue)
    while contrast(rgb(color), rgb(background)) < 4.5 and lightness > 0.28:
        lightness -= 0.015
        color = oklch_to_hex(lightness, acc_chroma, hue)
    return lightness, color


_DARK_ACCENT_BASE_L = rgb_to_oklch(*rgb(DARK_ACCENTS[0]))[0]
_LIGHT_ACCENT_BASE_L = rgb_to_oklch(*rgb(LIGHT_ACCENTS[0]))[0]


def _relative_accent(value, base_orig_l, target_base_l, acc_chroma, hue, *, low=0.50, high=0.91):
    delta = rgb_to_oklch(*rgb(value))[0] - base_orig_l
    lightness = max(low, min(high, target_base_l + delta))
    chroma = acc_chroma * (0.78 if lightness > 0.84 else 1.0)
    return oklch_to_hex(lightness, chroma, hue)


def graphite_colors(seeds, style=None):
    original = DARK_ACCENTS + LIGHT_ACCENTS + SURFACES
    seeds = _normalize_seeds(seeds)
    if seeds is None:
        return dict(zip(original, original))
    cfg = normalize_style(style)
    oled = _is_oled(cfg)
    (s_base, s_span), (a_base, a_span), _ = _intensity_params(cfg)
    (ph, pc), _ = seeds
    vib = _vibrancy(pc)
    surf_c = s_base + s_span * vib
    acc_c = a_base + a_span * vib

    colors = {value: _oklch_dark_surface(value, ph, surf_c, oled=oled) for value in DARK_SURFACES}
    colors.update({value: _oklch_light_surface(value, ph, surf_c) for value in LIGHT_SURFACES})

    dark_l, dark_primary = _primary_dark_accent(ph, acc_c, colors["313744"])
    light_l, light_primary = _primary_light_accent(ph, acc_c, colors["f9fafb"])
    colors[DARK_ACCENTS[0]] = dark_primary
    colors[LIGHT_ACCENTS[0]] = light_primary
    for value in DARK_ACCENTS[1:]:
        colors[value] = _relative_accent(value, _DARK_ACCENT_BASE_L, dark_l, acc_c, ph)
    for value in LIGHT_ACCENTS[1:]:
        colors[value] = _relative_accent(value, _LIGHT_ACCENT_BASE_L, light_l, acc_c, ph, low=0.32, high=0.72)
    return colors


def palette_css(colors, secondary=None):
    lines = [f"@define-color wc_{base} #{dynamic};\n" for base, dynamic in colors.items()]
    sec = secondary or colors.get("83b9b8", "83b9b8")
    lines.append(f"@define-color wc_secondary #{sec};\n")
    return "".join(lines)


def _window_buttons_css(mode):
    if mode in ("macos", "accent"):
        close, minimize, maximize = (
            ("#ff5f57", "#febc2e", "#28c840") if mode == "macos" else
            ("@wc_secondary", "alpha(@wc_83b9b8, 0.58)", "@wc_83b9b8")
        )
        button = "windowcontrols > button:not(.suggested-action):not(.destructive-action)"
        return f"""
/* Round title-bar buttons: paint the circle on the image, not the hit area. */
{button},
{button}:hover, {button}:active,
{button}.close:hover, {button}.close:active {{
  background-color: transparent;
  background-image: none;
  box-shadow: none;
  border: none;
}}

{button} {{
  padding: 0;
  margin: 0 3px;
  min-width: 18px;
  min-height: 18px;
}}

{button} > image {{
  min-width: 14px;
  min-height: 14px;
  padding: 0;
  margin: 0;
  border-radius: 9999px;
  -gtk-icon-size: 9px;
  color: transparent;
  box-shadow: inset 0 0 0 1px rgba(0, 0, 0, 0.14);
  transition: color 120ms ease, filter 120ms ease;
}}

{button}.close > image {{ background-color: {close}; }}
{button}.minimize > image {{ background-color: {minimize}; }}
{button}.maximize > image {{ background-color: {maximize}; }}

{button}:backdrop > image {{
  background-color: rgba(255, 255, 255, 0.20);
  box-shadow: none;
}}

{button}:hover > image, {button}:focus-visible > image {{
  color: rgba(0, 0, 0, 0.78);
  filter: brightness(1.10);
}}

{button}:active > image {{
  color: rgba(0, 0, 0, 0.78);
  filter: brightness(0.88);
}}
"""
    if mode == "minimal":
        return (
            "\n/* window buttons: minimal borderless */\n"
            "windowcontrols > button:not(.suggested-action):not(.destructive-action) {\n"
            "  background-color: transparent;\n"
            "  color: rgba(255, 255, 255, 0.65);\n"
            "  box-shadow: none;\n"
            "}\n"
            "windowcontrols > button:not(.suggested-action):not(.destructive-action):hover {\n"
            "  background-color: alpha(@wc_83b9b8, 0.20);\n"
            "  color: @wc_83b9b8;\n"
            "}\n"
            "windowcontrols > button.close:not(.suggested-action):not(.destructive-action):hover {\n"
            "  background-color: alpha(@wc_secondary, 0.28);\n"
            "  color: @wc_secondary;\n"
            "}\n"
        )
    return ""


def _bento_gtk_css(cfg):
    light = cfg["polarity"] == "light"
    base = "@wc_f3f4f6" if light else "@wc_23272f"
    card = "@wc_f9fafb" if light else "@wc_313744"
    accent = "@wc_63a6a5" if light else "@wc_83b9b8"
    fg = "rgba(22, 28, 38, 0.90)" if light else "rgba(255, 255, 255, 0.90)"
    fg_mid = "rgba(22, 28, 38, 0.76)" if light else "rgba(255, 255, 255, 0.78)"
    fg_dim = "rgba(22, 28, 38, 0.45)" if light else "rgba(255, 255, 255, 0.45)"
    fg_dis = "rgba(22, 28, 38, 0.30)" if light else "rgba(255, 255, 255, 0.32)"
    border = "rgba(22, 28, 38, 0.10)" if light else "rgba(255, 255, 255, 0.08)"
    hover_bg = "rgba(22, 28, 38, 0.06)" if light else "rgba(255, 255, 255, 0.06)"
    scroll_trough = "rgba(22, 28, 38, 0.06)" if light else "rgba(255, 255, 255, 0.06)"
    scroll_slider = "rgba(22, 28, 38, 0.28)" if light else "rgba(255, 255, 255, 0.30)"
    scroll_hover = "rgba(22, 28, 38, 0.45)" if light else "rgba(255, 255, 255, 0.48)"
    return f"""/* sidebar & surfaces: Bocchi Material Bento (floating rounded cards) */
.sidebar-pane,
.content-pane {{
  background-color: {base};
  color: {fg};
  border: none;
  box-shadow: none;
}}

.sidebar-pane headerbar,
.content-pane headerbar {{
  background-color: transparent;
  box-shadow: none;
  border: none;
}}

.sidebar-pane toolbarview > scrolledwindow,
.sidebar-pane toolbarview > placessidebar > scrolledwindow,
.sidebar-pane toolbarview > stacksidebar.sidebar > scrolledwindow {{
  background-color: {card};
  color: {fg};
  margin: 4px 8px 12px 10px;
  padding: 4px 2px;
  border-radius: 16px;
  border: 1px solid {border};
  box-shadow: none;
}}

.sidebar-pane toolbarview > scrolledwindow .navigation-sidebar,
.sidebar-pane toolbarview > placessidebar > scrolledwindow .navigation-sidebar,
.sidebar-pane toolbarview > stacksidebar.sidebar > scrolledwindow .navigation-sidebar,
listview.view.navigation-sidebar {{
  background-color: transparent;
  color: {fg};
}}

.sidebar-pane toolbarview > scrolledwindow .navigation-sidebar > row,
.sidebar-pane toolbarview > placessidebar > scrolledwindow .navigation-sidebar > row,
.sidebar-pane toolbarview > stacksidebar.sidebar > scrolledwindow .navigation-sidebar > row,
.sidebar-pane placessidebar .navigation-sidebar > row,
.sidebar-pane placessidebar .navigation-sidebar > row label.sidebar-label,
.sidebar-pane placessidebar .navigation-sidebar > row image.sidebar-icon,
.sidebar-pane placessidebar .navigation-sidebar > row.sidebar-new-bookmark-row,
.sidebar-pane placessidebar .navigation-sidebar > row.sidebar-new-bookmark-row image.sidebar-icon,
listview.view.navigation-sidebar > row {{
  color: {fg_mid};
  border-radius: 11px;
  transition: background-color 180ms cubic-bezier(0.22, 1, 0.36, 1), color 180ms ease;
}}

.sidebar-pane toolbarview > scrolledwindow .navigation-sidebar > row:hover,
.sidebar-pane toolbarview > placessidebar > scrolledwindow .navigation-sidebar > row:hover,
.sidebar-pane toolbarview > stacksidebar.sidebar > scrolledwindow .navigation-sidebar > row:hover,
.sidebar-pane placessidebar .navigation-sidebar > row:hover,
.sidebar-pane placessidebar .navigation-sidebar > row:hover label.sidebar-label,
.sidebar-pane placessidebar .navigation-sidebar > row:hover image.sidebar-icon,
listview.view.navigation-sidebar > row:hover {{
  background-color: {hover_bg};
  color: {fg};
}}

.sidebar-pane toolbarview > scrolledwindow .navigation-sidebar > row:selected,
.sidebar-pane toolbarview > placessidebar > scrolledwindow .navigation-sidebar > row:selected,
.sidebar-pane toolbarview > stacksidebar.sidebar > scrolledwindow .navigation-sidebar > row:selected,
.sidebar-pane placessidebar .navigation-sidebar > row:selected,
.sidebar-pane placessidebar .navigation-sidebar > row:selected label.sidebar-label,
.sidebar-pane placessidebar .navigation-sidebar > row:selected image.sidebar-icon,
listview.view.navigation-sidebar > row:selected {{
  background-color: alpha({accent}, 0.22);
  color: {accent};
  font-weight: 700;
}}

.sidebar-pane toolbarview > scrolledwindow .navigation-sidebar > row:selected:hover,
.sidebar-pane toolbarview > placessidebar > scrolledwindow .navigation-sidebar > row:selected:hover,
.sidebar-pane placessidebar .navigation-sidebar > row:selected:hover,
listview.view.navigation-sidebar > row:selected:hover {{
  background-color: alpha({accent}, 0.30);
  color: {accent};
}}

.sidebar-pane toolbarview > scrolledwindow .navigation-sidebar > row:disabled,
.sidebar-pane toolbarview > placessidebar > scrolledwindow .navigation-sidebar > row:disabled,
.sidebar-pane placessidebar .navigation-sidebar > row:disabled,
.sidebar-pane placessidebar .navigation-sidebar > row label.sidebar-label:disabled,
.sidebar-pane placessidebar .navigation-sidebar > row image.sidebar-icon:disabled,
listview.view.navigation-sidebar > row:disabled {{
  color: {fg_dis};
}}

.sidebar-pane toolbarview > scrolledwindow .navigation-sidebar .dim-label,
.sidebar-pane toolbarview > scrolledwindow .navigation-sidebar row label.subtitle,
.sidebar-pane toolbarview > placessidebar > scrolledwindow .navigation-sidebar .dim-label,
listview.view.navigation-sidebar .dim-label,
listview.view.navigation-sidebar row label.subtitle {{
  color: {fg_dim};
}}

.sidebar-pane placessidebar .navigation-sidebar > row button.sidebar-button,
.sidebar-pane toolbarview > scrolledwindow .navigation-sidebar > row button,
listview.view.navigation-sidebar > row button,
placessidebar .navigation-sidebar > row:selected button.sidebar-button {{
  color: {fg_mid};
}}

.sidebar-pane placessidebar .navigation-sidebar > row button.sidebar-button:hover,
.sidebar-pane toolbarview > scrolledwindow .navigation-sidebar > row button:hover,
listview.view.navigation-sidebar > row button:hover,
placessidebar .navigation-sidebar > row:selected button.sidebar-button:hover {{
  color: {fg};
}}

.sidebar-pane toolbarview > scrolledwindow scrollbar > range > trough,
.sidebar-pane toolbarview > placessidebar > scrolledwindow scrollbar > range > trough,
.sidebar-pane toolbarview > stacksidebar.sidebar > scrolledwindow scrollbar > range > trough {{
  background-color: {scroll_trough};
}}

.sidebar-pane toolbarview > scrolledwindow scrollbar > range > trough > slider,
.sidebar-pane toolbarview > placessidebar > scrolledwindow scrollbar > range > trough > slider,
.sidebar-pane toolbarview > stacksidebar.sidebar > scrolledwindow scrollbar > range > trough > slider {{
  background-color: {scroll_slider};
}}

.sidebar-pane toolbarview > scrolledwindow scrollbar > range > trough > slider:hover,
.sidebar-pane toolbarview > placessidebar > scrolledwindow scrollbar > range > trough > slider:hover,
.sidebar-pane toolbarview > stacksidebar.sidebar > scrolledwindow scrollbar > range > trough > slider:hover {{
  background-color: {scroll_hover};
}}

/* Bento cards across Libadwaita (Bocchi Tweaks, Settings, etc.) */
list.boxed-list,
.card {{
  background-color: {card};
  border: 1px solid {border};
  border-radius: 16px;
  box-shadow: none;
}}

list.boxed-list > row:first-child {{
  border-top-left-radius: 15px;
  border-top-right-radius: 15px;
}}

list.boxed-list > row:last-child {{
  border-bottom-left-radius: 15px;
  border-bottom-right-radius: 15px;
}}

/* Nautilus right Bento file canvas + pill pathbar */
.nautilus-window .nautilus-grid-view,
.nautilus-window .nautilus-list-view,
.nautilus-window .nautilus-network-view,
.nautilus-window placesview,
.nautilus-window tabview stack statuspage {{
  background-color: {card};
  border: 1px solid {border};
  border-radius: 16px;
  margin: 4px 10px 12px 2px;
}}

.nautilus-window .nautilus-grid-view .view,
.nautilus-window .nautilus-list-view columnview.view,
.nautilus-window .nautilus-network-view columnview.view {{
  background-color: transparent;
  border-radius: 15px;
}}

.nautilus-window .nautilus-pathbar,
.nautilus-window #NautilusPathBar {{
  background-color: {card};
  border: 1px solid {border};
  border-radius: 999px;
}}

/* Bocchi Tweaks sliding active sidebar pill */
.bocchi-nav-indicator {{
  background-color: alpha({accent}, 0.22);
  border-radius: 11px;
}}

.sidebar-pane toolbarview > scrolledwindow .bocchi-sliding-sidebar > row:selected,
.sidebar-pane toolbarview > scrolledwindow .bocchi-sliding-sidebar > row:selected:hover {{
  background-color: transparent;
}}
"""


def gtk_overrides_css(style=None):
    cfg = normalize_style(style)
    parts = []
    if cfg["gtk_sidebar"] == "bento":
        parts.append(_bento_gtk_css(cfg))
    elif cfg["gtk_sidebar"] != "clean":
        parts.append(
            "/* sidebar: colorful (Bocchi Material) */\n"
            ".navigation-sidebar > row {\n"
            "  transition: background-color 180ms cubic-bezier(0.22, 1, 0.36, 1), color 180ms ease;\n"
            "}\n"
            ".bocchi-nav-indicator {\n"
            "  background-color: @wc_313744;\n"
            "  border-radius: 11px;\n"
            "}\n"
            ".sidebar-pane toolbarview > scrolledwindow .bocchi-sliding-sidebar > row:selected,\n"
            ".sidebar-pane toolbarview > scrolledwindow .bocchi-sliding-sidebar > row:selected:hover {\n"
            "  background-color: transparent;\n"
            "}\n"
        )
    else:
        parts.append(
            "/* sidebar: clean subtle dark with crisp light typography */\n"
            ".sidebar-pane toolbarview > scrolledwindow,\n"
            ".sidebar-pane toolbarview > placessidebar > scrolledwindow,\n"
            ".sidebar-pane toolbarview > stacksidebar.sidebar > scrolledwindow,\n"
            "listview.view.navigation-sidebar {\n"
            "  background-color: @wc_292e38;\n"
            "  color: rgba(255, 255, 255, 0.87);\n"
            "}\n\n"
            ".sidebar-pane toolbarview > scrolledwindow .navigation-sidebar > row,\n"
            ".sidebar-pane toolbarview > placessidebar > scrolledwindow .navigation-sidebar > row,\n"
            ".sidebar-pane toolbarview > stacksidebar.sidebar > scrolledwindow .navigation-sidebar > row,\n"
            ".sidebar-pane placessidebar .navigation-sidebar > row,\n"
            ".sidebar-pane placessidebar .navigation-sidebar > row label.sidebar-label,\n"
            ".sidebar-pane placessidebar .navigation-sidebar > row image.sidebar-icon,\n"
            ".sidebar-pane placessidebar .navigation-sidebar > row.sidebar-new-bookmark-row,\n"
            ".sidebar-pane placessidebar .navigation-sidebar > row.sidebar-new-bookmark-row image.sidebar-icon,\n"
            "listview.view.navigation-sidebar > row {\n"
            "  color: rgba(255, 255, 255, 0.82);\n"
            "  transition: background-color 180ms cubic-bezier(0.22, 1, 0.36, 1), color 180ms ease;\n"
            "}\n\n"
            ".sidebar-pane toolbarview > scrolledwindow .navigation-sidebar > row:hover,\n"
            ".sidebar-pane toolbarview > placessidebar > scrolledwindow .navigation-sidebar > row:hover,\n"
            ".sidebar-pane toolbarview > stacksidebar.sidebar > scrolledwindow .navigation-sidebar > row:hover,\n"
            ".sidebar-pane toolbarview > scrolledwindow .navigation-sidebar > row:active,\n"
            ".sidebar-pane toolbarview > placessidebar > scrolledwindow .navigation-sidebar > row:active,\n"
            ".sidebar-pane toolbarview > stacksidebar.sidebar > scrolledwindow .navigation-sidebar > row:active,\n"
            ".sidebar-pane placessidebar .navigation-sidebar > row:hover,\n"
            ".sidebar-pane placessidebar .navigation-sidebar > row:hover label.sidebar-label,\n"
            ".sidebar-pane placessidebar .navigation-sidebar > row:hover image.sidebar-icon,\n"
            "listview.view.navigation-sidebar > row:hover,\n"
            "listview.view.navigation-sidebar > row:active {\n"
            "  color: #ffffff;\n"
            "}\n\n"
            ".sidebar-pane toolbarview > scrolledwindow .navigation-sidebar > row:disabled,\n"
            ".sidebar-pane toolbarview > placessidebar > scrolledwindow .navigation-sidebar > row:disabled,\n"
            ".sidebar-pane toolbarview > stacksidebar.sidebar > scrolledwindow .navigation-sidebar > row:disabled,\n"
            ".sidebar-pane placessidebar .navigation-sidebar > row:disabled,\n"
            ".sidebar-pane placessidebar .navigation-sidebar > row label.sidebar-label:disabled,\n"
            ".sidebar-pane placessidebar .navigation-sidebar > row image.sidebar-icon:disabled,\n"
            "listview.view.navigation-sidebar > row:disabled {\n"
            "  color: rgba(255, 255, 255, 0.35);\n"
            "}\n\n"
            ".sidebar-pane toolbarview > scrolledwindow .navigation-sidebar .dim-label,\n"
            ".sidebar-pane toolbarview > scrolledwindow .navigation-sidebar row label.subtitle,\n"
            ".sidebar-pane toolbarview > placessidebar > scrolledwindow .navigation-sidebar .dim-label,\n"
            ".sidebar-pane toolbarview > stacksidebar.sidebar > scrolledwindow .navigation-sidebar .dim-label,\n"
            "listview.view.navigation-sidebar .dim-label,\n"
            "listview.view.navigation-sidebar row label.subtitle {\n"
            "  color: rgba(255, 255, 255, 0.55);\n"
            "}\n\n"
            ".sidebar-pane placessidebar .navigation-sidebar > row button.sidebar-button,\n"
            ".sidebar-pane toolbarview > scrolledwindow .navigation-sidebar > row button,\n"
            ".sidebar-pane toolbarview > stacksidebar.sidebar > scrolledwindow .navigation-sidebar > row button,\n"
            "listview.view.navigation-sidebar > row button,\n"
            "placessidebar .navigation-sidebar > row:selected button.sidebar-button {\n"
            "  color: rgba(255, 255, 255, 0.80);\n"
            "}\n\n"
            ".sidebar-pane placessidebar .navigation-sidebar > row button.sidebar-button:hover,\n"
            ".sidebar-pane placessidebar .navigation-sidebar > row button.sidebar-button:focus,\n"
            ".sidebar-pane placessidebar .navigation-sidebar > row button.sidebar-button:active,\n"
            ".sidebar-pane placessidebar .navigation-sidebar > row button.sidebar-button:checked,\n"
            ".sidebar-pane toolbarview > scrolledwindow .navigation-sidebar > row button:hover,\n"
            ".sidebar-pane toolbarview > scrolledwindow .navigation-sidebar > row button:focus,\n"
            ".sidebar-pane toolbarview > scrolledwindow .navigation-sidebar > row button:active,\n"
            ".sidebar-pane toolbarview > scrolledwindow .navigation-sidebar > row button:checked,\n"
            "listview.view.navigation-sidebar > row button:hover,\n"
            "listview.view.navigation-sidebar > row button:focus,\n"
            "listview.view.navigation-sidebar > row button:active,\n"
            "listview.view.navigation-sidebar > row button:checked {\n"
            "  color: #ffffff;\n"
            "}\n\n"
            ".sidebar-pane placessidebar .navigation-sidebar > row button.sidebar-button:disabled,\n"
            ".sidebar-pane toolbarview > scrolledwindow .navigation-sidebar > row button:disabled,\n"
            "listview.view.navigation-sidebar > row button:disabled {\n"
            "  color: rgba(255, 255, 255, 0.35);\n"
            "}\n\n"
            ".sidebar-pane toolbarview > scrolledwindow .navigation-sidebar > row:selected,\n"
            ".sidebar-pane toolbarview > placessidebar > scrolledwindow .navigation-sidebar > row:selected,\n"
            ".sidebar-pane toolbarview > stacksidebar.sidebar > scrolledwindow .navigation-sidebar > row:selected,\n"
            ".sidebar-pane placessidebar .navigation-sidebar > row:selected,\n"
            ".sidebar-pane placessidebar .navigation-sidebar > row:selected label.sidebar-label,\n"
            ".sidebar-pane placessidebar .navigation-sidebar > row:selected image.sidebar-icon,\n"
            "listview.view.navigation-sidebar > row:selected {\n"
            "  background-color: alpha(@wc_83b9b8, 0.22);\n"
            "  color: @wc_83b9b8;\n"
            "}\n\n"
            ".sidebar-pane toolbarview > scrolledwindow .navigation-sidebar > row:selected:hover,\n"
            ".sidebar-pane toolbarview > placessidebar > scrolledwindow .navigation-sidebar > row:selected:hover,\n"
            ".sidebar-pane placessidebar .navigation-sidebar > row:selected:hover,\n"
            "listview.view.navigation-sidebar > row:selected:hover {\n"
            "  background-color: alpha(@wc_83b9b8, 0.30);\n"
            "  color: @wc_83b9b8;\n"
            "}\n\n"
            ".sidebar-pane toolbarview > scrolledwindow scrollbar > range > trough,\n"
            ".sidebar-pane toolbarview > placessidebar > scrolledwindow scrollbar > range > trough,\n"
            ".sidebar-pane toolbarview > stacksidebar.sidebar > scrolledwindow scrollbar > range > trough {\n"
            "  background-color: rgba(255, 255, 255, 0.08);\n"
            "}\n\n"
            ".sidebar-pane toolbarview > scrolledwindow scrollbar > range > trough > slider,\n"
            ".sidebar-pane toolbarview > placessidebar > scrolledwindow scrollbar > range > trough > slider,\n"
            ".sidebar-pane toolbarview > stacksidebar.sidebar > scrolledwindow scrollbar > range > trough > slider {\n"
            "  background-color: rgba(255, 255, 255, 0.35);\n"
            "}\n\n"
            ".sidebar-pane toolbarview > scrolledwindow scrollbar > range > trough > slider:hover,\n"
            ".sidebar-pane toolbarview > placessidebar > scrolledwindow scrollbar > range > trough > slider:hover,\n"
            ".sidebar-pane toolbarview > stacksidebar.sidebar > scrolledwindow scrollbar > range > trough > slider:hover {\n"
            "  background-color: rgba(255, 255, 255, 0.55);\n"
            "}\n\n"
            ".bocchi-nav-indicator {\n"
            "  background-color: alpha(@wc_83b9b8, 0.22);\n"
            "  border-radius: 11px;\n"
            "}\n\n"
            ".sidebar-pane toolbarview > scrolledwindow .bocchi-sliding-sidebar > row:selected,\n"
            ".sidebar-pane toolbarview > scrolledwindow .bocchi-sliding-sidebar > row:selected:hover {\n"
            "  background-color: transparent;\n"
            "}\n"
        )
    parts.append(_window_buttons_css(cfg["window_buttons"]))
    return "".join(parts)


def parameterize(css, palette_uri):
    colors = graphite_colors(None)

    def substitute(match):
        literal, rgba, red, green, blue, opacity = match.groups()
        if literal:
            value = literal.lower()
        else:
            channels = tuple(map(int, (red, green, blue)))
            if any(channel > 255 for channel in channels):
                return match[0]
            value = "".join(f"{channel:02x}" for channel in channels)
        if value not in colors:
            return match[0]
        reference = f"@wc_{value}"
        return f"alpha({reference}, {opacity})" if rgba and opacity else reference

    return f'@import url("{palette_uri}");\n' + CSS_COLOR.sub(substitute, css)


def recolor_folder(svg, colors):
    return SVG_COLOR.sub(lambda match: "#" + colors[match[1].lower()], svg)


def folder_colors(seeds, style=None):
    seeds = _normalize_seeds(seeds)
    if seeds is None:
        return dict(zip(FOLDERS, FOLDERS))
    cfg = normalize_style(style)
    oled = _is_oled(cfg)
    (s_base, s_span), (a_base, a_span), _ = _intensity_params(cfg)
    (ph, pc), _ = seeds
    vib = _vibrancy(pc)
    surf_c = s_base + s_span * vib
    acc_c = a_base + a_span * vib
    bg = _oklch_dark_surface("313744", ph, surf_c, oled=oled)
    dark_l, _ = _primary_dark_accent(ph, acc_c, bg)
    return {
        "477e7c": oklch_to_hex(max(0.42, dark_l - 0.16), acc_c * 1.05, ph),
        "629b9a": oklch_to_hex(max(0.48, dark_l - 0.10), acc_c * 1.02, ph),
        "74aeac": oklch_to_hex(max(0.54, dark_l - 0.05), acc_c * 1.00, ph),
        "91c3c2": oklch_to_hex(min(0.85, dark_l + 0.04), acc_c * 0.95, ph),
    }


def shell_colors(seeds, style=None):
    cfg = normalize_style(style)
    seeds = _normalize_seeds(seeds)
    colors = graphite_colors(seeds, cfg)
    if seeds is None:
        for value in SHELL_ACCENTS + SHELL_SECONDARY + SHELL_SURFACES:
            colors[value] = value
        return colors

    oled = _is_oled(cfg)
    (s_base, s_span), (a_base, a_span), (sec_base, sec_span) = _intensity_params(cfg)
    (ph, pc), (sh, sc) = seeds
    vib = _vibrancy(pc)
    sec_vib = _vibrancy(sc)
    surf_c = s_base + s_span * vib
    acc_c = a_base + a_span * vib
    sec_c = sec_base + sec_span * sec_vib

    dark_l = rgb_to_oklch(*rgb(colors["83b9b8"]))[0]
    for value in SHELL_SURFACES:
        colors[value] = _oklch_dark_surface(value, ph, surf_c, oled=oled)
    for value in SHELL_ACCENTS:
        colors[value] = _relative_accent(value, _DARK_ACCENT_BASE_L, dark_l, acc_c, ph)

    color_mode = cfg["colors"]
    if color_mode == "mono":
        colors["c89dbf"] = colors["83b9b8"]
        colors["b891b0"] = colors["73b0af"]
        colors["a884a0"] = colors["62a7a5"]
        colors["eac985"] = colors["83b9b8"]
        for extra in SHELL_MULTICOLOR:
            colors[extra] = colors["83b9b8"]
        # Graphite bakes these Quick Settings hover/pressed colors into RGBA.
        for original in ("7badac", "cb8ca3"):
            colors[original] = colors["73b0af"]
        for original in ("73a3a2", "b87f94"):
            colors[original] = colors["62a7a5"]
    elif color_mode == "multicolor":
        # Keep Graphite's classic multicolor accents intact; only primary teal & surfaces adapt.
        pass
    else:
        # dual | dual-pure | soft
        sec_l = 0.78
        secondary = oklch_to_hex(sec_l, sec_c, sh)
        while contrast(rgb(secondary), rgb(colors["292e38"])) < 5.0 and sec_l < 0.92:
            sec_l += 0.015
            secondary = oklch_to_hex(sec_l, sec_c, sh)
        colors["c89dbf"] = secondary
        colors["b891b0"] = oklch_to_hex(max(0.55, sec_l - 0.045), sec_c * 1.02, sh)
        colors["a884a0"] = oklch_to_hex(max(0.50, sec_l - 0.09), sec_c * 1.04, sh)
        if color_mode == "dual-pure":
            colors["eac985"] = secondary
    return colors


def shell_center_color(colors, mode):
    if mode in ("dual", "multicolor"):
        return "eac985"
    if mode == "soft":
        return "f3f6f8"
    if mode == "dual-pure":
        return colors.get("c89dbf", colors["83b9b8"])
    return colors["83b9b8"]


def shell_variant_css(style, colors, workspace_thumb=None):
    """Composable GNOME Shell CSS layer for panel architecture and glass/soft overrides."""
    cfg = normalize_style(style)
    panel = cfg["panel"]
    color_mode = cfg["colors"]
    surface = cfg["surface"]

    accent = "#" + colors["83b9b8"]
    center = "#" + shell_center_color(colors, color_mode)
    ar, ag, ab = rgb_ints(colors["83b9b8"])
    br, bg, bb = rgb_ints(colors["292e38"])
    sr, sg, sb = rgb_ints(colors["313744"])
    bar_alpha = 1.0 if surface == "solid" else (0.78 if surface == "oled" else 0.70)
    popup_alpha = 1.0 if surface == "solid" else (0.84 if surface == "oled" else 0.78)
    bar_rgba = f"rgba({br}, {bg}, {bb}, {bar_alpha})"
    popup_rgba = f"rgba({sr}, {sg}, {sb}, {popup_alpha})"
    accent_soft = f"rgba({ar}, {ag}, {ab}, 0.18)"
    accent_border = f"rgba({ar}, {ag}, {ab}, 0.65)" if color_mode != "soft" else "rgba(255, 255, 255, 0.14)"

    blocks = [f"\n/* Wallpaper Carousel style layer: panel={panel} colors={color_mode} surface={surface} */\n"]

    if surface != "solid":
        blocks.append(f"""
.popup-menu-content,
.quick-settings,
.calendar-popover,
.message-list {{
  background-color: {popup_rgba};
  border: 1px solid rgba(255, 255, 255, 0.10);
}}
""")

    if color_mode == "soft" and panel == "pills":
        blocks.append(f"""
#panel .panel-button,
#panel .panel-button:hover,
#panel .panel-button#panelActivities,
#panel .panel-button#panelActivities:hover,
#panel #panelCenter .panel-button,
#panel #panelCenter .panel-button:hover,
#panel .panel-button.clock-display .clock,
#panel .panel-button.clock-display:hover .clock,
#panel Gjs_ui_panel_QuickSettings.panel-button,
#panel Gjs_ui_panel_QuickSettings.panel-button:hover {{
  background-color: {bar_rgba};
  box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.14);
}}

#panel #panelCenter .panel-button,
#panel .panel-button.clock-display .clock {{
  color: {center};
}}

#panel #panelCenter .panel-button.clock-display,
#panel #panelCenter .panel-button.clock-display:hover {{
  background-color: transparent;
  box-shadow: none;
}}
""")

    if panel == "island":
        blocks.append(f"""
#panel,
#panel.transparent-panel,
#panel.dark-panel,
#panel.light-panel,
#panel.contrasted-panel {{
  margin: 6px 12px 0 12px;
  border-radius: 18px !important;
  height: 36px;
  background-color: {bar_rgba} !important;
  box-shadow: inset 0 0 0 1.5px {accent_border} !important;
  padding: 0 6px;
}}

#panel.bocchi-island-attached {{
  -bocchi-square-panel: 1px;
  margin: 0;
  border-radius: 0 !important;
  height: 42px;
  box-shadow: inset 0 -1px 0 {accent_border} !important;
}}

#panel .panel-button,
#panel .panel-button#panelActivities,
#panel #panelCenter .panel-button,
#panel .panel-button.clock-display .clock,
#panel Gjs_ui_panel_QuickSettings.panel-button {{
  background-color: transparent;
  box-shadow: none;
  margin: 3px 2px;
}}

#panel .panel-button:hover,
#panel .panel-button#panelActivities:hover,
#panel #panelCenter .panel-button:hover,
#panel .panel-button.clock-display:hover .clock,
#panel Gjs_ui_panel_QuickSettings.panel-button:hover {{
  background-color: {accent_soft};
  box-shadow: none;
}}

#panel .panel-button.clock-display,
#panel .panel-button.clock-display:hover,
#panel #panelCenter .panel-button.clock-display,
#panel #panelCenter .panel-button.clock-display:hover {{
  background-color: transparent;
  box-shadow: none;
}}

#panel:overview, #panel.unlock-screen, #panel.lock-screen,
#panel.bocchi-island-attached:overview,
#panel.bocchi-island-attached.unlock-screen,
#panel.bocchi-island-attached.lock-screen {{
  margin: 0;
  border-radius: 0 !important;
  background-color: transparent !important;
  box-shadow: none !important;
}}
""")
    elif panel == "glass-bar":
        blocks.append(f"""
#panel {{
  margin: 0;
  border-radius: 0;
  height: 34px;
  background-color: {bar_rgba};
  border-bottom: 1px solid {accent_border} !important;
  box-shadow: none !important;
}}

#panel .panel-button,
#panel .panel-button#panelActivities,
#panel #panelCenter .panel-button,
#panel .panel-button.clock-display .clock,
#panel Gjs_ui_panel_QuickSettings.panel-button {{
  background-color: transparent;
  box-shadow: none;
  margin: 2px;
}}

#panel .panel-button:hover,
#panel .panel-button#panelActivities:hover,
#panel #panelCenter .panel-button:hover,
#panel .panel-button.clock-display:hover .clock,
#panel Gjs_ui_panel_QuickSettings.panel-button:hover {{
  background-color: {accent_soft};
  box-shadow: none;
}}

#panel .panel-button.clock-display,
#panel .panel-button.clock-display:hover,
#panel #panelCenter .panel-button.clock-display,
#panel #panelCenter .panel-button.clock-display:hover {{
  background-color: transparent;
  box-shadow: none;
}}

#panel:overview, #panel.unlock-screen, #panel.lock-screen {{
  background-color: transparent;
  border-bottom: none !important;
}}
""")
    elif panel == "ghost":
        blocks.append(f"""
#panel {{
  background-color: transparent;
  box-shadow: none !important;
  height: 34px;
}}

#panel .panel-button,
#panel .panel-button#panelActivities,
#panel #panelCenter .panel-button,
#panel .panel-button.clock-display .clock,
#panel Gjs_ui_panel_QuickSettings.panel-button {{
  background-color: transparent;
  box-shadow: none;
  text-shadow: 0 1px 3px rgba(0, 0, 0, 0.72);
  margin: 2px;
}}

#panel .panel-button:hover,
#panel .panel-button#panelActivities:hover,
#panel #panelCenter .panel-button:hover,
#panel .panel-button.clock-display:hover .clock,
#panel Gjs_ui_panel_QuickSettings.panel-button:hover {{
  background-color: rgba(255, 255, 255, 0.14);
  box-shadow: none;
}}

#panel .panel-button.clock-display,
#panel .panel-button.clock-display:hover,
#panel #panelCenter .panel-button.clock-display,
#panel #panelCenter .panel-button.clock-display:hover {{
  background-color: transparent;
  box-shadow: none;
}}
""")

    if workspace_thumb:
        blocks.append(f"""
.workspace-thumbnails .workspace-thumbnail,
.overview-components-dark #overviewGroup .workspace-thumbnail,
.overview-components-light #overviewGroup .workspace-thumbnail,
.overview-components-transparent #overviewGroup .workspace-thumbnail {{
  background-image: url("{workspace_thumb}");
  background-size: cover;
  border-radius: 12px;
}}
""")

    return "".join(blocks)


def recolor_shell_css(css, colors, style=None, workspace_thumb=None):
    def substitute(match):
        literal, rgba, red, green, blue, opacity = match.groups()
        if literal:
            value = literal.lower()
            return f"#{colors[value]}" if value in colors else match[0]
        channels = tuple(map(int, (red, green, blue)))
        if any(channel > 255 for channel in channels):
            return match[0]
        value = "".join(f"{channel:02x}" for channel in channels)
        if value not in colors:
            return match[0]
        dynamic = colors[value]
        nr, ng, nb = rgb_ints(dynamic)
        return f"rgba({nr}, {ng}, {nb}, {opacity})" if rgba and opacity else f"rgb({nr}, {ng}, {nb})"

    recolored = CSS_COLOR.sub(substitute, css)
    return recolored + shell_variant_css(style, colors, workspace_thumb=workspace_thumb)


def recolor_shell_svg(svg, colors):
    return re.sub(
        r"#([0-9a-f]{6})(?![0-9a-f])",
        lambda match: "#" + colors.get(match[1].lower(), match[1]),
        svg,
        flags=re.IGNORECASE,
    )
