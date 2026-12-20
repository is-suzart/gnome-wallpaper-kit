"""Frame and title-bar button state for the Janelas page (no widgets).

The service follows changes made outside the app: button-layout in
org.gnome.desktop.wm.preferences and the style.json file. A local change that
is still pending is never replaced by an external value. It also restores the
page defaults with the real defaults of palette_colors and of the WM schema,
keeping the _set_style_value and button-layout flow of the window.
"""

import json
import sys
from pathlib import Path

import gi

gi.require_version("Gio", "2.0")
from gi.repository import Gio  # noqa: E402

SCHEMA_WM = "org.gnome.desktop.wm.preferences"
LAYOUT_KEY = "button-layout"
FRAME_KEYS = ("window_frame", "border_width", "window_buttons")
FALLBACK_STYLE = {"window_frame": "outline", "border_width": 2, "window_buttons": "graphite"}
FALLBACK_LAYOUT = "appmenu:close"
_CAROUSEL = (Path(__file__).resolve().parents[1] / "extension"
             / "bocchi-box@is-suzart" / "modules" / "carousel")


def _palette():
    """Import palette_colors, adding the extension modules path once."""
    try:
        import palette_colors
    except Exception:
        if not _CAROUSEL.is_dir() or str(_CAROUSEL) in sys.path:
            return None
        sys.path.insert(0, str(_CAROUSEL))
        try:
            import palette_colors
        except Exception:
            return None
    return palette_colors


def style_defaults():
    """Real frame/button defaults of palette_colors, with a safe fallback."""
    source = getattr(_palette(), "DEFAULT_STYLE", None) or {}
    defaults = {key: source[key] for key in FRAME_KEYS if key in source}
    return defaults or dict(FALLBACK_STYLE)


def style_path():
    getter = getattr(_palette(), "style_config_path", None)
    try:
        return Path(getter()) if getter is not None else None
    except Exception:
        return None


def parse_layout(raw):
    """Same reading as the window: side plus the minimize/maximize tiles."""
    left, _, right = (raw or "").partition(":")
    left_tokens = [token.strip() for token in left.split(",") if token.strip()]
    right_tokens = [token.strip() for token in right.split(",") if token.strip()]
    side = "left" if "close" in left_tokens else "right"
    active = left_tokens if side == "left" else right_tokens
    return {"side": side, "minimize": "minimize" in active, "maximize": "maximize" in active}


def default_layout():
    """Default button layout read from the WM schema itself."""
    source = Gio.SettingsSchemaSource.get_default()
    schema = source.lookup(SCHEMA_WM, True) if source is not None else None
    raw = FALLBACK_LAYOUT
    if schema is not None and schema.has_key(LAYOUT_KEY):
        try:
            raw = schema.get_key(LAYOUT_KEY).get_default_value().get_string() or FALLBACK_LAYOUT
        except Exception:
            raw = FALLBACK_LAYOUT
    return parse_layout(raw)


class WindowStyleState:
    """Follows external state and restores the page defaults."""

    def __init__(self, window, *, wm=None, path=None):
        self.window = window
        self._wm = wm
        self._path = Path(path) if path is not None else style_path()
        self._pending = {}   # key -> local value not yet confirmed outside
        self._handler = None
        self._monitor = None

    # ------------------------------------------------------------- pending
    def note_local(self, key, value):
        """Remember a local change so an external value cannot replace it."""
        self._pending[key] = value

    def _accept(self, key, value):
        """True when an external value may be adopted for this key."""
        pending = self._pending.get(key)
        if pending is None:
            return True
        if pending == value:
            del self._pending[key]   # our own write landed outside
        return False

    # ------------------------------------------------------------ external
    def apply_external_layout(self, raw):
        changed = False
        for key, value in parse_layout(raw).items():
            if not self._accept(key, value):
                continue
            if self.window.buttons.get(key) != value:
                self.window.buttons[key] = value
                changed = True
        if changed:
            self.window._sync_ui_from_state()
            preview = getattr(self.window, "preview", None)
            if preview is not None:
                preview.queue_draw()
        return changed

    def apply_external_style(self, data):
        present = set(data)
        source = _palette()
        data = source.normalize_style(data) if source is not None else data
        changed = False
        for key in FRAME_KEYS:
            if key not in present:
                continue
            value = data.get(key)
            if value is None or not self._accept(key, value):
                continue
            if self.window.style.get(key) != value:
                self.window.style[key] = value
                changed = True
        if changed:
            self.window._sync_ui_from_state()
        return changed

    def _read_style_file(self):
        if self._path is None or not self._path.is_file():
            return None
        try:
            data = json.loads(self._path.read_text())
        except (OSError, ValueError):
            return None
        return data if isinstance(data, dict) else None

    def _on_layout(self, settings, _key):
        self.apply_external_layout(settings.get_string(LAYOUT_KEY))

    def _on_file(self, _monitor, _file, _other, _event):
        data = self._read_style_file()
        if data is not None:
            self.apply_external_style(data)

    # --------------------------------------------------------------- watch
    def watch(self):
        if self._wm is None:
            source = Gio.SettingsSchemaSource.get_default()
            if source is not None and source.lookup(SCHEMA_WM, True) is not None:
                self._wm = Gio.Settings.new(SCHEMA_WM)
        if self._wm is not None and self._handler is None:
            self._handler = self._wm.connect("changed::" + LAYOUT_KEY, self._on_layout)
        if self._path is not None and self._monitor is None:
            try:
                self._monitor = Gio.File.new_for_path(str(self._path.parent)).monitor_directory(
                    Gio.FileMonitorFlags.NONE, None)
                self._monitor.connect("changed", self._on_file)
            except Exception:
                self._monitor = None

    def stop(self):
        if self._wm is not None and self._handler is not None:
            self._wm.disconnect(self._handler)
        self._handler = None
        if self._monitor is not None:
            self._monitor.cancel()
        self._monitor = None

    # ------------------------------------------------------------ defaults
    def restore_defaults(self):
        """Restore frame and title-bar buttons, keeping every other style key."""
        window = self.window
        for key, value in style_defaults().items():
            self.note_local(key, value)
            window._set_style_value(key, value)
        target = default_layout()
        if window.buttons.get("side") != target["side"]:
            self.note_local("side", target["side"])
            window._set_style_value("_button_side", target["side"])
        for kind in ("minimize", "maximize"):
            if window.buttons.get(kind) != target[kind]:
                self.note_local(kind, target[kind])
                window._on_button_toggle(kind, target[kind])
        window._sync_ui_from_state()
