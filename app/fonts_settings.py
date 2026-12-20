"""GSettings logic for the Fonts page of Bocchi Tweaks (no UI code).

Only the keys owned by the page are touched: the three font names and the text
scale of `org.gnome.desktop.interface`. Every write is a no-op when the value
already matches, so a control never fights an external change.
"""

import gi

gi.require_version("PangoCairo", "1.0")
from gi.repository import Gio, PangoCairo  # noqa: E402

SCHEMA = "org.gnome.desktop.interface"
FONT_KEYS = ("font-name", "document-font-name", "monospace-font-name")
SCALE_KEY = "text-scaling-factor"
PAGE_KEYS = FONT_KEYS + (SCALE_KEY,)
MIN_SCALE, MAX_SCALE = 0.5, 3.0
FALLBACK_FAMILIES = (
    "Cantarell", "DejaVu Sans", "DejaVu Sans Mono", "Noto Sans", "Noto Sans Mono",
    "Ubuntu", "Ubuntu Mono",
)


def split_font(value):
    """Return `(family, size)` from a GSettings font string such as `Cantarell 11`."""
    parts = (value or "").split()
    if not parts:
        return "Sans", 11.0
    try:
        size = float(parts[-1])
    except ValueError:
        return " ".join(parts), 11.0
    return " ".join(parts[:-1]) or "Sans", size


def join_font(family, size):
    """Build a GSettings font string, keeping integer sizes clean."""
    text = f"{float(size):.1f}".rstrip("0").rstrip(".")
    return f"{family} {text}"


def list_families():
    """Sorted font families available to the session."""
    try:
        families = PangoCairo.FontMap.get_default().list_families()
    except Exception:  # pragma: no cover - depends on the Pango font map
        return list(FALLBACK_FAMILIES)
    names = sorted({family.get_name() for family in families})
    return names or list(FALLBACK_FAMILIES)


class FontsSettings:
    """Thin wrapper over the interface schema, limited to the Fonts page keys."""

    def __init__(self, settings=None):
        self._settings = settings or Gio.Settings.new(SCHEMA)
        self._handlers = {}

    @property
    def settings(self):
        return self._settings

    def get(self, key):
        if key == SCALE_KEY:
            return float(self._settings.get_double(key))
        return self._settings.get_string(key)

    def snapshot(self):
        """All page values as a dict, for the live preview."""
        return {key: self.get(key) for key in PAGE_KEYS}

    def set(self, key, value):
        """Write one page key; returns the value actually stored."""
        if key == SCALE_KEY:
            value = min(MAX_SCALE, max(MIN_SCALE, float(value)))
            if abs(value - self.get(key)) > 1e-4:
                self._settings.set_double(key, value)
            return value
        value = str(value).strip()
        if value and value != self.get(key):
            self._settings.set_string(key, value)
        return value

    def is_default(self, key):
        """True when the key has no user value."""
        return self._settings.get_user_value(key) is None

    def reset_page(self):
        """Restore only the keys owned by this page."""
        for key in PAGE_KEYS:
            self._settings.reset(key)

    def connect_changed(self, callback):
        """Call `callback(key)` for changes made anywhere; returns handler ids."""
        if self._handlers:
            return list(self._handlers.values())
        for key in PAGE_KEYS:
            self._handlers[key] = self._settings.connect(
                f"changed::{key}", lambda _settings, name=key: callback(name),
            )
        return list(self._handlers.values())

    def disconnect(self):
        for handler in self._handlers.values():
            self._settings.disconnect(handler)
        self._handlers.clear()
