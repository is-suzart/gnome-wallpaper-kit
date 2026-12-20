"""GSettings logic for the Windows page of Bocchi Tweaks (no UI code).

Only the keys owned by the page are touched: `center-new-windows` and
`attach-modal-dialogs` from `org.gnome.mutter`, plus
`action-double-click-titlebar` from `org.gnome.desktop.wm.preferences`.
Window snapping is never written here: Tiling Shell keeps owning the tiling.
A key that is missing from the schema or not writable stays read-only in the UI.
"""

import gi

gi.require_version("Gio", "2.0")
from gi.repository import Gio  # noqa: E402

SCHEMA_MUTTER = "org.gnome.mutter"
SCHEMA_WM = "org.gnome.desktop.wm.preferences"
CENTER_KEY = "center-new-windows"
ATTACH_KEY = "attach-modal-dialogs"
DOUBLE_KEY = "action-double-click-titlebar"
PAGE_KEYS = (CENTER_KEY, ATTACH_KEY, DOUBLE_KEY)
KEY_SCHEMA = {CENTER_KEY: SCHEMA_MUTTER, ATTACH_KEY: SCHEMA_MUTTER, DOUBLE_KEY: SCHEMA_WM}
KEY_LABELS = {
    CENTER_KEY: ("Centralizar novas janelas", "Abre as janelas no centro da tela"),
    ATTACH_KEY: ("Anexar diálogos", "Diálogos modais acompanham a janela mãe"),
    DOUBLE_KEY: ("Duplo clique no título", "Ação ao clicar duas vezes na barra de título"),
}
DOUBLE_CLICK_ITEMS = (
    ("none", "Nada"),
    ("minimize", "Minimizar"),
    ("toggle-maximize", "Maximizar"),
    ("toggle-maximize-horizontally", "Maximizar na horizontal"),
    ("toggle-maximize-vertically", "Maximizar na vertical"),
    ("lower", "Rebaixar"),
    ("menu", "Menu da janela"),
)
FALLBACK_VALUES = {DOUBLE_KEY: "none", CENTER_KEY: False, ATTACH_KEY: False}
TILING_SHELL_UUID = "tilingshell@ferrarodomenico.com"


def _lookup(schema_id):
    source = Gio.SettingsSchemaSource.get_default()
    return source.lookup(schema_id, True) if source is not None else None


def tiling_shell_enabled():
    """True when Tiling Shell is enabled; the page never changes its snapping."""
    try:
        shell = Gio.Settings.new("org.gnome.shell")
        return TILING_SHELL_UUID in shell.get_strv("enabled-extensions")
    except Exception:  # pragma: no cover - schema may be absent
        return False


class WindowsSettings:
    """Thin wrapper over the window-behaviour keys owned by the page."""

    def __init__(self, settings=None):
        self._sources = {}
        self._schemas = {}
        self._handlers = {}
        if settings is not None:  # injected {schema_id: Gio.Settings} for tests
            self._sources = dict(settings)
            return
        for schema_id in (SCHEMA_MUTTER, SCHEMA_WM):
            schema = _lookup(schema_id)
            if schema is not None:
                self._schemas[schema_id] = schema
                self._sources[schema_id] = Gio.Settings.new_full(schema, None, None)

    def _source(self, key):
        return self._sources.get(KEY_SCHEMA[key])

    def available(self, key):
        schema = self._schemas.get(KEY_SCHEMA[key])
        if self._source(key) is None:
            return False
        return schema is None or schema.has_key(key)

    def writable(self, key):
        if not self.available(key):   # never ask a source about a missing key
            return False
        return bool(self._source(key).is_writable(key))

    def double_click_items(self, current=None):
        """Schema items plus the stored value when it comes from outside."""
        items = list(DOUBLE_CLICK_ITEMS)
        if current is not None and current not in {value for value, _label in items}:
            items.append((str(current), str(current)))
        return items

    def get(self, key):
        if not self.available(key):   # fallback without an invalid schema call
            return FALLBACK_VALUES.get(key, False)
        source = self._source(key)
        if key == DOUBLE_KEY:
            return source.get_string(key)
        return source.get_boolean(key)

    def set(self, key, value):
        """Write one page key; returns True when the stored value changed."""
        if not (self.available(key) and self.writable(key)):
            return False
        source = self._source(key)
        if key == DOUBLE_KEY:
            value = str(value)
            if value == self.get(key):
                return False
            source.set_string(key, value)
            return True
        value = bool(value)
        if value == self.get(key):
            return False
        source.set_boolean(key, value)
        return True

    def is_default(self, key):
        if not self.available(key):
            return True
        return self._source(key).get_user_value(key) is None

    def reset_page(self):
        """Restore only the keys owned by this page."""
        for key in PAGE_KEYS:
            source = self._source(key)
            if source is not None and self.available(key) and self.writable(key):
                source.reset(key)

    def connect_changed(self, callback):
        """Call `callback(key)` for changes made anywhere; returns handler ids."""
        if self._handlers:
            return list(self._handlers.values())
        for key in PAGE_KEYS:
            source = self._source(key)
            if source is None or not self.available(key):
                continue
            self._handlers[key] = source.connect(
                f"changed::{key}", lambda _settings, name=key: callback(name),
            )
        return list(self._handlers.values())

    def disconnect(self):
        for key, handler in list(self._handlers.items()):
            source = self._source(key)
            if source is not None:
                source.disconnect(handler)
        self._handlers.clear()
