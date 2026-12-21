"""Keyboard shortcut catalog, conflict lookup and custom keybindings (no UI).

The catalog mirrors the groups gnome-control-center edits on GNOME 51 and adds
the window, workspace and overview bindings the session still reads from
GSettings. Every shortcut is a plain `as` key, so editing only needs
`Gio.Settings`; nothing here calls gnome-control-center.
"""

from pathlib import Path
from typing import NamedTuple

from gi.repository import Gdk, Gio, GLib, Gtk

from bocchi_settings import has_key, settings_for

MEDIA_KEYS = "org.gnome.settings-daemon.plugins.media-keys"
CUSTOM_SCHEMA = "org.gnome.settings-daemon.plugins.media-keys.custom-keybinding"
CUSTOM_BASE = "/org/gnome/settings-daemon/plugins/media-keys/custom-keybindings"
CUSTOM_LIST_KEY = "custom-keybindings"
CUSTOM_BINDING_KEY = "binding"
CUSTOM_KEYS = ("name", "command", CUSTOM_BINDING_KEY)
DISABLED = "Desativado"
BOX_UUID = "bocchi-box@is-suzart"

WM = "org.gnome.desktop.wm.keybindings"
SHELL = "org.gnome.shell.keybindings"
MUTTER = "org.gnome.mutter.keybindings"
WAYLAND = "org.gnome.mutter.wayland.keybindings"

# Schemas whose `as` keys are live shortcuts in a GNOME session.
SYSTEM_SCHEMAS = (WM, SHELL, MUTTER, WAYLAND, MEDIA_KEYS)


def _numbered(prefix, count):
    return tuple(f"{prefix}-{number}" for number in range(1, count + 1))


# (section title, ((schema, keys), ...)) in display order.
SECTIONS = (
    ("Janelas", ((WM, (
        "close", "maximize", "unmaximize", "minimize", "toggle-maximized", "toggle-fullscreen",
        "activate-window-menu", "begin-move", "begin-resize", "move-to-center", "show-desktop",
        "raise", "lower", "raise-or-lower", "always-on-top", "toggle-on-all-workspaces",
        "maximize-horizontally", "maximize-vertically", "panel-run-dialog",
        "switch-applications", "switch-applications-backward", "switch-windows", "switch-windows-backward",
        "switch-group", "switch-group-backward", "cycle-windows", "cycle-windows-backward",
        "cycle-group", "cycle-group-backward",
    )),)),
    ("Monitores", (
        (MUTTER, ("toggle-tiled-left", "toggle-tiled-right", "switch-monitor", "rotate-monitor")),
        (WM, ("move-to-monitor-left", "move-to-monitor-right", "move-to-monitor-up", "move-to-monitor-down")),
        (SHELL, ("screen-brightness-up", "screen-brightness-down", "screen-brightness-cycle")),
    )),
    ("Espaços de trabalho", ((WM, (
        "switch-to-workspace-left", "switch-to-workspace-right", "switch-to-workspace-up",
        "switch-to-workspace-down", "switch-to-workspace-last", *_numbered("switch-to-workspace", 12),
        "move-to-workspace-left", "move-to-workspace-right", "move-to-workspace-up",
        "move-to-workspace-down", "move-to-workspace-last", *_numbered("move-to-workspace", 12),
    )),)),
    ("Visão geral e notificações", ((SHELL, (
        "toggle-overview", "toggle-application-view", "toggle-quick-settings", "toggle-message-tray",
        "focus-active-notification", "shift-overview-up", "shift-overview-down",
        *_numbered("switch-to-application", 9), *_numbered("open-new-window-application", 9),
    )),)),
    ("Capturas de tela", ((SHELL, (
        "screenshot", "screenshot-window", "show-screenshot-ui", "show-screen-recording-ui",
    )),)),
    ("Som e mídia", ((MEDIA_KEYS, (
        "volume-mute", "volume-down", "volume-up", "mic-mute", "media", "play", "pause", "stop",
        "previous", "next", "eject",
    )),)),
    ("Iniciadores", ((MEDIA_KEYS, (
        "help", "control-center", "calculator", "email", "www", "home", "search",
    )),)),
    ("Sistema", ((MEDIA_KEYS, ("logout", "reboot", "shutdown", "screensaver")),)),
    ("Acessibilidade", ((MEDIA_KEYS, (
        "magnifier", "magnifier-zoom-in", "magnifier-zoom-out", "screenreader",
        "on-screen-keyboard", "increase-text-size", "decrease-text-size", "toggle-contrast",
    )),)),
    ("Digitação", ((WM, ("switch-input-source", "switch-input-source-backward")),)),
)

# Mutter ships untranslated summaries; keep these labels in the app language.
LABEL_OVERRIDES = {
    (MUTTER, "toggle-tiled-left"): "Encaixar janela à esquerda",
    (MUTTER, "toggle-tiled-right"): "Encaixar janela à direita",
    (MUTTER, "switch-monitor"): "Alternar configurações do monitor",
    (MUTTER, "rotate-monitor"): "Girar o monitor",
    (MUTTER, "cancel-input-capture"): "Cancelar captura de entrada",
}

# Shortcuts owned by the Bocchi extensions, edited on the Módulos page.
BOCCHI_SHORTCUTS = (
    ("org.gnome.shell.extensions.wallpaper-carousel", "toggle-carousel", "Carrossel"),
    ("org.gnome.shell.extensions.nandomo-clipboard", "open-clipboard", "Clipboard"),
    ("org.gnome.shell.extensions.bocchi-notes", "open-notes", "Notas"),
)

MODIFIER_KEYVALS = frozenset(
    getattr(Gdk, name, 0) for name in (
        "KEY_Shift_L", "KEY_Shift_R", "KEY_Control_L", "KEY_Control_R", "KEY_Alt_L", "KEY_Alt_R",
        "KEY_Meta_L", "KEY_Meta_R", "KEY_Super_L", "KEY_Super_R", "KEY_Hyper_L", "KEY_Hyper_R",
        "KEY_Caps_Lock", "KEY_Shift_Lock", "KEY_Scroll_Lock", "KEY_Num_Lock", "KEY_Mode_switch",
        "KEY_ISO_Level3_Shift", "KEY_ISO_Level5_Shift", "KEY_ISO_Level3_Latch", "KEY_ISO_Level5_Latch",
    )
)
_is_modifier = getattr(Gdk, "keyval_is_modifier", lambda _keyval: False)

# Keys that only make sense with a real modifier, as in gnome-control-center.
FORBIDDEN_KEYVALS = frozenset(
    getattr(Gdk, name, 0) for name in (
        "KEY_Home", "KEY_Left", "KEY_Up", "KEY_Right", "KEY_Down", "KEY_Page_Up", "KEY_Page_Down",
        "KEY_End", "KEY_Tab", "KEY_KP_Enter", "KEY_Return", "KEY_Mode_switch",
    )
)
PLAIN_RANGES = (
    (Gdk.KEY_a, Gdk.KEY_z), (Gdk.KEY_A, Gdk.KEY_Z), (Gdk.KEY_0, Gdk.KEY_9),
    (Gdk.KEY_kana_fullstop, Gdk.KEY_semivoicedsound),
    (Gdk.KEY_Arabic_comma, Gdk.KEY_Arabic_sukun),
    (Gdk.KEY_Serbian_dje, Gdk.KEY_Cyrillic_HARDSIGN),
    (Gdk.KEY_Greek_ALPHAaccent, Gdk.KEY_Greek_omega),
    (Gdk.KEY_hebrew_doublelowline, Gdk.KEY_hebrew_taf),
    (Gdk.KEY_Thai_kokai, Gdk.KEY_Thai_lekkao),
    (Gdk.KEY_Hangul_Kiyeog, Gdk.KEY_Hangul_J_YeorinHieuh),
)


def parse_accel(accel):
    """`(keyval, mask)` of an accelerator string, or None when empty or invalid."""
    if not accel or not str(accel).strip():
        return None
    ok, keyval, mask = Gtk.accelerator_parse(str(accel))
    if not ok or not keyval:
        return None
    return Gdk.keyval_to_lower(keyval), mask & Gtk.accelerator_get_default_mod_mask()


def accel_label(accel):
    """Human label of an accelerator, or `DISABLED` when it has none."""
    parsed = parse_accel(accel)
    if parsed is None:
        return DISABLED
    return Gtk.accelerator_get_label(*parsed) or str(accel)


def is_valid_binding(keyval, mask):
    """Whether a captured key event can become a shortcut."""
    if not keyval or keyval in MODIFIER_KEYVALS or _is_modifier(keyval):
        return False
    # GTK reserves Tab for focus navigation, but GNOME accepts it with a
    # system modifier, including the default workspace and app switchers.
    if not Gtk.accelerator_valid(keyval, mask) and not (keyval == Gdk.KEY_Tab and mask):
        return False
    if mask & ~Gdk.ModifierType.SHIFT_MASK:
        return True
    if keyval in FORBIDDEN_KEYVALS or any(low <= keyval <= high for low, high in PLAIN_RANGES):
        return False
    return not (keyval == Gdk.KEY_space and not mask)


def accel_from_event(keyval, state):
    """Accelerator string for a key event, or None when it cannot be a shortcut."""
    if keyval == Gdk.KEY_ISO_Left_Tab:
        keyval = Gdk.KEY_Tab
    mask = state & Gtk.accelerator_get_default_mod_mask()
    if not is_valid_binding(keyval, mask):
        return None
    return Gtk.accelerator_name(keyval, mask)


def _is_binding_key(settings, key):
    return _key_type(settings, key) == "as"


def _key_type(settings, key):
    return settings.props.settings_schema.get_key(key).get_value_type().dup_string()


def supports_multiple(settings, key):
    """Whether a key can hold several combinations (custom shortcuts hold one)."""
    return has_key(settings, key) and _key_type(settings, key) == "as"


def binding_strings(value):
    """Read the stored strings, including values GTK cannot label."""
    if value is None:
        return []
    data = value.unpack()
    return [data] if isinstance(data, str) else list(data)


def bindings_of(settings, key):
    """Non-empty accelerator strings of one key.

    System shortcuts are `as`; GNOME 51 stores the custom keybinding as `s`.
    """
    if not has_key(settings, key):
        return []
    values = binding_strings(settings.get_value(key))
    return [accel for accel in values if parse_accel(accel) is not None]


def default_bindings(settings, key):
    """Accelerators the schema defines as the default of one key."""
    if not has_key(settings, key):
        return []
    values = binding_strings(settings.get_default_value(key))
    return [accel for accel in values if parse_accel(accel) is not None]


def static_bindings(settings, key):
    """Hardware combinations gnome-settings-daemon keeps active next to `key`."""
    return bindings_of(settings, f"{key}-static")


def set_binding(settings, key, accels):
    """Replace the combinations of one `as` key; returns False when locked."""
    if not has_key(settings, key) or not settings.is_writable(key):
        return False
    return bool(settings.set_value(key, _binding_value(_key_type(settings, key), accels)))


def _binding_value(value_type, accels):
    if value_type == "s":
        return GLib.Variant("s", accels[0] if accels else "")
    return GLib.Variant("as", list(accels))


def reset_binding(settings, key):
    """Restore the schema default of one key, leaving every other key alone."""
    if not has_key(settings, key) or not settings.is_writable(key):
        return False
    settings.reset(key)
    return True


def is_default_binding(settings, key):
    """Whether a key still holds its schema default."""
    return has_key(settings, key) and settings.get_value(key) == settings.get_default_value(key)


def key_label(settings, key):
    """Translated summary of a key, with the app override when there is one."""
    schema = settings.props.settings_schema
    override = LABEL_OVERRIDES.get((schema.get_id(), key))
    if override:
        return override
    return schema.get_key(key).get_summary() or key


def catalog_entries():
    """`(section, schema id, key, label)` for each catalog entry installed here."""
    schemas = {}
    for section, groups in SECTIONS:
        for schema_id, keys in groups:
            if schema_id not in schemas:
                schemas[schema_id] = settings_for(schema_id)
            settings = schemas[schema_id]
            if settings is None:
                continue
            for key in keys:
                if has_key(settings, key) and _is_binding_key(settings, key):
                    yield section, schema_id, key, key_label(settings, key)


def extension_settings(schema_id, uuid=BOX_UUID):
    """Settings of an extension schema, looked up in the installed extension dirs."""
    data_home = Path(GLib.get_user_data_dir())
    repo = Path(__file__).resolve().parents[1] / "extension" / BOX_UUID / "schemas"
    for directory in (
        data_home / "gnome-shell/extensions" / uuid / "schemas",
        repo,
        Path("/usr/share/gnome-shell/extensions") / uuid / "schemas",
        Path("/usr/share/gnome-shell/extensions") / BOX_UUID / "schemas",
    ):
        if not directory.is_dir():
            continue
        source = Gio.SettingsSchemaSource.new_from_directory(
            str(directory), Gio.SettingsSchemaSource.get_default(), False)
        schema = source.lookup(schema_id, True)
        if schema is not None:
            return Gio.Settings.new_full(schema, None, None)
    return None


class Binding:
    """One live shortcut: a GSettings `as` key or a custom keybinding path."""

    __slots__ = ("settings", "key", "path", "label", "origin", "static")

    def __init__(self, settings, key, label, origin, *, path=None, static=False):
        self.settings = settings
        self.key = key
        self.path = path
        self.label = label
        self.origin = origin
        self.static = static

    @property
    def ident(self):
        """Identity used to skip the shortcut being edited."""
        return (self.path or self.settings.props.settings_schema.get_id(), self.key)

    @property
    def writable(self):
        return not self.static and self.settings.is_writable(self.key)

    def __repr__(self):
        return f"<Binding {self.ident} {self.origin}{' static' if self.static else ''}>"


def system_bindings():
    """Every live GNOME combination as `(accelerator, Binding)`, static keys included."""
    for schema_id in SYSTEM_SCHEMAS:
        settings = settings_for(schema_id)
        if settings is None:
            continue
        schema = settings.props.settings_schema
        for key in schema.list_keys():
            if key == CUSTOM_LIST_KEY or not _is_binding_key(settings, key):
                continue
            for accel in bindings_of(settings, key):
                yield accel, Binding(settings, key, key_label(settings, key), "GNOME",
                                     static=key.endswith("-static"))


def bocchi_bindings():
    """Live combinations owned by the Bocchi extensions as `(accelerator, Binding)`."""
    for schema_id, key, label in BOCCHI_SHORTCUTS:
        settings = extension_settings(schema_id)
        if settings is None:
            continue
        for accel in bindings_of(settings, key):
            yield accel, Binding(settings, key, label, "Bocchi")


class CustomShortcut:
    """One entry of the `custom-keybindings` list."""

    __slots__ = ("path", "settings", "name", "command", "bindings")

    def __init__(self, path, settings, name, command, bindings):
        self.path = path
        self.settings = settings
        self.name = name
        self.command = command
        self.bindings = bindings


class CustomKeybindings:
    """The `custom-keybindings` list and its relocatable per-shortcut schemas."""

    def __init__(self, settings=None):
        self.settings = settings if settings is not None else settings_for(MEDIA_KEYS)
        self._probe = self.settings_at(f"{CUSTOM_BASE}/custom0/") if self.settings is not None else None

    def settings_at(self, path):
        return settings_for(CUSTOM_SCHEMA, path)

    @property
    def available(self):
        return (has_key(self.settings, CUSTOM_LIST_KEY) and self._probe is not None)

    @property
    def writable(self):
        return self.available and self.settings.is_writable(CUSTOM_LIST_KEY)

    def paths(self):
        return list(self.settings.get_strv(CUSTOM_LIST_KEY)) if self.available else []

    def entries(self):
        """Every registered custom shortcut, in list order."""
        entries = []
        for path in self.paths():
            settings = self.settings_at(path)
            if settings is None:
                continue
            entries.append(CustomShortcut(
                path, settings, settings.get_string("name"), settings.get_string("command"),
                bindings_of(settings, CUSTOM_BINDING_KEY)))
        return entries

    def bindings(self):
        """Live custom combinations as `(accelerator, Binding)`."""
        for entry in self.entries():
            for accel in entry.bindings:
                yield accel, Binding(entry.settings, CUSTOM_BINDING_KEY,
                                     entry.name or "Atalho personalizado", "GNOME", path=entry.path)

    def create(self, name, command, accel=""):
        """Register a new custom shortcut and return its path, or None on failure."""
        if not self.writable:
            return None
        used = set(self.paths())
        number = 0
        while f"{CUSTOM_BASE}/custom{number}/" in used:
            number += 1
        path = f"{CUSTOM_BASE}/custom{number}/"
        settings = self.settings_at(path)
        if settings is None:
            return None
        if not (self._write(settings, "name", name) and self._write(settings, "command", command)
                and set_binding(settings, CUSTOM_BINDING_KEY, [accel] if accel else [])):
            return None
        if not self.settings.set_strv(CUSTOM_LIST_KEY, self.paths() + [path]):
            for key in CUSTOM_KEYS:
                if has_key(settings, key) and settings.is_writable(key):
                    settings.reset(key)
            return None
        return path

    def update(self, path, name, command):
        """Change the name and command of one custom shortcut."""
        settings = self.settings_at(path)
        if settings is None:
            return False
        return self._write(settings, "name", name) and self._write(settings, "command", command)

    def set_bindings(self, path, accels):
        """Replace the combinations of one custom shortcut."""
        settings = self.settings_at(path)
        return settings is not None and set_binding(settings, CUSTOM_BINDING_KEY, accels)

    def remove(self, path):
        """Drop one custom shortcut from the list and clear its keys."""
        if not self.writable or path not in self.paths():
            return False
        if not self.settings.set_strv(CUSTOM_LIST_KEY, [item for item in self.paths() if item != path]):
            return False
        settings = self.settings_at(path)
        if settings is not None:
            for key in CUSTOM_KEYS:
                if has_key(settings, key) and settings.is_writable(key):
                    settings.reset(key)
        return True

    @staticmethod
    def _write(settings, key, value):
        if not has_key(settings, key) or not settings.is_writable(key):
            return False
        return bool(settings.set_string(key, value))


def _ident(value):
    if value is None:
        return None
    return value.ident if isinstance(value, Binding) else tuple(value)


def find_conflicts(accel, *, ignore=None, custom=None):
    """Live shortcuts already using `accel`, skipping the one being edited."""
    target = parse_accel(accel)
    if target is None:
        return []
    skip = _ident(ignore)
    custom = custom or CustomKeybindings()
    found = []
    for source in (system_bindings, bocchi_bindings, custom.bindings):
        for current, binding in source():
            if binding.ident != skip and parse_accel(current) == target:
                found.append(binding)
    return found


def clear_conflict(binding, accel):
    """Drop `accel` from a conflicting shortcut, keeping its other combinations."""
    target = parse_accel(accel)
    if binding.static or target is None:
        return False
    remaining = [item for item in binding_strings(binding.settings.get_value(binding.key))
                 if parse_accel(item) != target]
    return set_binding(binding.settings, binding.key, remaining)


class ConflictChange(NamedTuple):
    binding: Binding
    before: GLib.Variant
    after: GLib.Variant


def plan_conflicts(accels, *, ignore=None, custom=None):
    """Snapshot each binding that would lose one of the requested combinations."""
    claimed = {parsed for accel in accels if (parsed := parse_accel(accel)) is not None}
    if not claimed:
        return {}
    skip = _ident(ignore)
    custom = custom or CustomKeybindings()
    changes = {}
    for source in (system_bindings, bocchi_bindings, custom.bindings):
        for current, binding in source():
            ident = binding.ident
            if ident == skip or ident in changes or parse_accel(current) not in claimed:
                continue
            before = binding.settings.get_value(binding.key)
            remaining = [value for value in binding_strings(before) if parse_accel(value) not in claimed]
            if remaining != binding_strings(before):
                after = _binding_value(before.get_type_string(), remaining)
                changes[ident] = ConflictChange(binding, before, after)
    return changes


def apply_binding_change(settings, key, expected, accels, conflicts, *, reset=False):
    """Release conflicting keys before writing the target and undo releases on failure."""
    if not settings.is_writable(key) or settings.get_value(key) != expected:
        return False
    changes = tuple(conflicts.values())
    if any(not binding.writable or binding.settings.get_value(binding.key) != before
           for binding, before, _after in changes):
        return False

    released = []
    applied = False
    try:
        for binding, before, after in changes:
            other, other_key = binding.settings, binding.key
            if not binding.writable or other.get_value(other_key) != before:
                return False
            previous = other.get_user_value(other_key)
            if not other.set_value(other_key, after):
                return False
            released.append((binding, after, previous))
        if settings.get_value(key) != expected or not settings.is_writable(key):
            return False
        if reset:
            desired = settings.get_default_value(key)
            settings.reset(key)
            applied = settings.get_value(key) == desired
        else:
            applied = set_binding(settings, key, accels)
        return applied
    finally:
        if not applied:
            for binding, after, previous in reversed(released):
                other, other_key = binding.settings, binding.key
                if not binding.writable or other.get_value(other_key) != after:
                    continue
                if previous is None:
                    other.reset(other_key)
                else:
                    other.set_value(other_key, previous)
