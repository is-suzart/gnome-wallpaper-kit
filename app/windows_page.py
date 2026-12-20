"""Windows page of Bocchi Tweaks.

Frame and title-bar controls (shared with Aparência) plus the window behaviour
keys of `org.gnome.mutter` and `org.gnome.desktop.wm.preferences`. Each control
reads the current value, follows changes made outside the app and is disabled
when the key is missing or not writable. Tiling Shell is respected: nothing here
writes snapping or tiling keys.
"""

from gi.repository import Adw, Gtk

from window_frame_controls import build_window_frame_card
from window_style_state import WindowStyleState
from windows_settings import (
    ATTACH_KEY, CENTER_KEY, DOUBLE_CLICK_ITEMS, DOUBLE_KEY, KEY_LABELS, PAGE_KEYS,
    WindowsSettings, tiling_shell_enabled,
)


class WindowsPage(Gtk.Box):
    def __init__(self, window, settings=None):
        super().__init__(orientation=Gtk.Orientation.VERTICAL, spacing=12)
        self.window = window
        self.settings = settings or WindowsSettings()
        self.state = getattr(window, "_window_style_state", None) or WindowStyleState(window)
        window._window_style_state = self.state
        self._double_values = [value for value, _label in DOUBLE_CLICK_ITEMS]
        self._controls = {}
        self._syncing = False
        self._watching = False
        self._build_hero()
        self.append(build_window_frame_card(window, page="windows"))
        self._build_behaviour()
        self._sync()
        window.connect("map", self._on_map)
        window.connect("unrealize", lambda *_: self.dispose())

    # ------------------------------------------------------------------ build
    def _build_hero(self):
        card, content = self.window._make_card(hero=True, spacing=8, pad=18)
        title = Gtk.Label(label="Janelas", xalign=0)
        title.add_css_class("bocchi-hero-title")
        content.append(title)
        subtitle = Gtk.Label(label="Moldura, botões e comportamento das janelas", xalign=0)
        subtitle.add_css_class("bocchi-sub")
        content.append(subtitle)
        reset = self.window._make_pill_button(
            "Restaurar padrões", icon_name="edit-undo-symbolic", on_click=self._reset_page,
        )
        reset.set_halign(Gtk.Align.START)
        content.append(reset)
        self.append(card)

    def _build_behaviour(self):
        card, content = self.window._make_card(spacing=12)
        group = Adw.PreferencesGroup(title="Comportamento")
        for key in (CENTER_KEY, ATTACH_KEY):
            group.add(self._build_switch_row(key))
        group.add(self._build_double_click_row())
        content.append(group)
        if tiling_shell_enabled():
            note = Gtk.Label(
                label="O encaixe de janelas continua com o Tiling Shell; esta página não o altera.",
                xalign=0, wrap=True,
            )
            note.add_css_class("bocchi-sub")
            content.append(note)
        self.append(card)

    def _build_switch_row(self, key):
        title, subtitle = KEY_LABELS[key]
        row = Adw.ActionRow(title=title, subtitle=subtitle)
        switch = Gtk.Switch(valign=Gtk.Align.CENTER)
        switch.update_property([Gtk.AccessibleProperty.LABEL], [title])
        switch.connect("notify::active", lambda *_a, k=key: self._write_bool(k))
        row.add_suffix(switch)
        row.set_activatable_widget(switch)
        self._controls[key] = switch
        self._register(key, title, subtitle, switch)
        return row

    def _build_double_click_row(self):
        title, subtitle = KEY_LABELS[DOUBLE_KEY]
        model = Gtk.StringList.new([label for _value, label in DOUBLE_CLICK_ITEMS])
        row = Adw.ComboRow(title=title, subtitle=subtitle, model=model)
        row.connect("notify::selected", lambda *_a: self._write_double())
        self._controls[DOUBLE_KEY] = row
        self._register(DOUBLE_KEY, title, subtitle, row)
        return row

    def _register(self, key, title, subtitle, widget):
        index = getattr(self.window, "search_index", None)
        if index is not None:
            index.register(key, title, subtitle, widget=widget, page="windows",
                           terms=("janela", "janelas", "comportamento"))

    # ------------------------------------------------------------------- sync
    def _sync(self):
        self._syncing = True
        try:
            for key, control in self._controls.items():
                usable = self.settings.available(key) and self.settings.writable(key)
                control.set_sensitive(usable)
                if key == DOUBLE_KEY:
                    current = self.settings.get(key)
                    items = self.settings.double_click_items(current)
                    self._double_values = [value for value, _label in items]
                    control.set_model(Gtk.StringList.new([label for _v, label in items]))
                    control.set_selected(self._double_values.index(current))
                else:
                    control.set_active(bool(self.settings.get(key)))
        finally:
            self._syncing = False

    # ------------------------------------------------------------------ write
    def _write_bool(self, key):
        if not self._syncing:
            self.settings.set(key, self._controls[key].get_active())

    def _write_double(self):
        if self._syncing:
            return
        row = self._controls[DOUBLE_KEY]
        index = row.get_selected()
        if 0 <= index < len(self._double_values):
            self.settings.set(DOUBLE_KEY, self._double_values[index])

    def _reset_page(self, *_args):
        """Restore behaviour keys plus the frame and title-bar buttons."""
        self.settings.reset_page()
        self.state.restore_defaults()
        self._sync()

    # ------------------------------------------------------------------ watch
    def _on_map(self, *_args):
        if not self._watching:
            self.settings.connect_changed(lambda _key: self._sync())
            self._watching = True
            self.state.watch()
        self._sync()

    def dispose(self):
        self.settings.disconnect()
        self.state.stop()
        self._watching = False
