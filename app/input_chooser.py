"""Searchable dialog that adds an XKB layout to the input sources."""

from gi.repository import Adw, Gdk, Gtk, Pango

from input_sources import XKB
from nav_routes import normalize

ADDED = "Já está na lista"


def _row(title, details):
    row = Gtk.ListBoxRow()
    box = Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL, spacing=10)
    text = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=2, hexpand=True, valign=Gtk.Align.CENTER)
    label = Gtk.Label(label=title, xalign=0, wrap=True, wrap_mode=Pango.WrapMode.WORD_CHAR)
    label.add_css_class("bocchi-list-title")
    details_label = Gtk.Label(label=details, xalign=0, wrap=True, wrap_mode=Pango.WrapMode.WORD_CHAR)
    details_label.add_css_class("bocchi-list-subtitle")
    text.append(label)
    text.append(details_label)
    box.append(text)
    row.set_child(box)
    return row, details_label


class SourceChooser(Adw.Dialog):
    """Lists every known layout; the ones already in the session stay disabled."""

    def __init__(self, sources, notify):
        super().__init__()
        self._sources = sources
        self._notify = notify
        self._ids = {}
        self._details = {}
        self._rows = []
        self.set_title("Adicionar fonte de entrada")
        self.set_content_width(520)
        self.set_content_height(560)

        toolbar = Adw.ToolbarView()
        toolbar.add_top_bar(Adw.HeaderBar())
        box = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=10)
        for side in ("top", "bottom", "start", "end"):
            getattr(box, f"set_margin_{side}")(12)
        self.entry = Gtk.SearchEntry(placeholder_text="Buscar layout, idioma ou código")
        self.entry.connect("search-changed", lambda *_args: self._filter())
        self.entry.connect("activate", lambda *_args: self._activate_first())
        entry_keys = Gtk.EventControllerKey()
        entry_keys.connect("key-pressed", self._on_entry_key)
        self.entry.add_controller(entry_keys)
        box.append(self.entry)

        self.list = Gtk.ListBox(selection_mode=Gtk.SelectionMode.SINGLE)
        self.list.add_css_class("bocchi-card")
        self.list.add_css_class("bocchi-results-list")
        self.list.connect("row-activated", lambda _list, row: self._activate(row))
        list_keys = Gtk.EventControllerKey()
        list_keys.connect("key-pressed", self._on_list_key)
        self.list.add_controller(list_keys)
        box.append(Gtk.ScrolledWindow(child=self.list, vexpand=True,
                                      hscrollbar_policy=Gtk.PolicyType.NEVER))
        toolbar.set_content(box)
        self.set_child(toolbar)

        names = sources.catalog.names()
        for layout_id, (name, short) in sorted(names.items(), key=lambda item: item[1][0].casefold()):
            details = " · ".join(part for part in (short, layout_id) if part)
            row, details_label = _row(name, details)
            self._ids[row] = layout_id
            self._details[row] = (details_label, details)
            self._rows.append((row, normalize(f"{name} {short} {layout_id}")))
            self.list.append(row)

    def open(self, parent):
        """Show the chooser with an empty search and the current list state."""
        listed = {(source.type, source.id) for source in self._sources.entries()}
        for row, layout_id in self._ids.items():
            added = (XKB, layout_id) in listed
            row.set_sensitive(not added)
            self._details[row][0].set_label(ADDED if added else self._details[row][1])
        self.entry.set_text("")
        self._filter()
        self.present(parent)
        self.entry.grab_focus()

    def _visible(self):
        return [row for row, _haystack in self._rows if row.get_visible() and row.get_sensitive()]

    def _filter(self):
        tokens = normalize(self.entry.get_text()).split()
        for row, haystack in self._rows:
            row.set_visible(not tokens or all(token in haystack for token in tokens))
        visible = self._visible()
        selected = self.list.get_selected_row()
        if selected not in visible:
            self.list.select_row(visible[0] if visible else None)

    def _activate_first(self):
        visible = self._visible()
        if visible:
            selected = self.list.get_selected_row()
            self._activate(selected if selected in visible else visible[0])

    def _activate(self, row):
        layout_id = self._ids.get(row)
        if layout_id is None or not row.get_sensitive():
            return
        described = self._sources.catalog.describe(layout_id)
        if self._sources.add(XKB, layout_id):
            self._notify(f"Fonte adicionada: {described[0] if described else layout_id}")
            self.close()
        else:
            self._notify("Não foi possível adicionar a fonte de entrada.")

    def _on_entry_key(self, _controller, keyval, _keycode, _state):
        visible = self._visible()
        if not visible:
            return False
        if keyval in (Gdk.KEY_Return, Gdk.KEY_KP_Enter):
            self._activate_first()
            return True
        if keyval == Gdk.KEY_Down:
            self.list.select_row(visible[0])
            visible[0].grab_focus()
            return True
        return False

    def _on_list_key(self, _controller, keyval, _keycode, _state):
        visible = self._visible()
        if keyval == Gdk.KEY_Up and visible and self.list.get_selected_row() is visible[0]:
            self.entry.grab_focus()
            return True
        return False
