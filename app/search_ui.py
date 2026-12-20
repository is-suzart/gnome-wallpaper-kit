"""Global search of Bocchi Tweaks: Ctrl+K, arrows, Enter and Esc.

The dialog lists entries from `SearchIndex`. An internal result opens its page
and highlights the control; an external result identifies the GNOME Settings and
opens the real panel through `gnome-control-center`.
"""

from gi.repository import Gdk, GLib, Gtk, Pango

from bocchi_grouped_list import list_icon
from nav_routes import open_external_panel

CSS = b".bocchi-search-hit { outline: 2px solid currentColor; outline-offset: 4px; }"
HINT = "↑ ↓ navegam · Enter abre · Esc fecha"


def _install_css():
    display = Gdk.Display.get_default()
    if display is None:
        return
    provider = Gtk.CssProvider.new()
    provider.load_from_data(CSS)
    Gtk.StyleContext.add_provider_for_display(display, provider, Gtk.STYLE_PROVIDER_PRIORITY_USER)


def _scroll_to(widget):
    node = widget
    while node is not None and not isinstance(node, Gtk.ScrolledWindow):
        node = node.get_parent()
    if node is None:
        return
    adjustment = node.get_vadjustment()
    child = node.get_child()
    if adjustment is None or child is None:
        return
    try:
        point = widget.translate_coordinates(child, 0, 0)
        if point is None:
            return
        _x, y = point
    except Exception:  # pragma: no cover - widget not allocated yet
        return
    target = y - adjustment.get_page_size() / 3
    adjustment.set_value(max(adjustment.get_lower(),
                             min(target, adjustment.get_upper() - adjustment.get_page_size())))


def _highlight(widget):
    widget.add_css_class("bocchi-search-hit")
    try:
        widget.grab_focus()
    except Exception:  # pragma: no cover - not focusable
        pass
    _scroll_to(widget)
    GLib.timeout_add(2600, lambda: (widget.remove_css_class("bocchi-search-hit"), False)[1])
    return GLib.SOURCE_REMOVE


def reveal(window, item):
    """Open the page of an internal result and highlight its control."""
    if item.get("page"):
        window.open_route(item["page"])
    activate = item.get("activate")
    if activate is not None:
        activate()
    widget = item.get("widget")
    if widget is not None:
        GLib.timeout_add(120, _highlight, widget)


class SearchDialog:
    def __init__(self, window):
        self.window = window
        self.dialog = None
        self._results = []
        _install_css()
        self._attach_shortcut()

    def _attach_shortcut(self):
        controller = Gtk.EventControllerKey()
        controller.set_propagation_phase(Gtk.PropagationPhase.CAPTURE)
        controller.connect("key-pressed", self._on_window_key)
        self.window.add_controller(controller)

    def _on_window_key(self, _controller, keyval, _keycode, state):
        if Gdk.keyval_to_lower(keyval) == Gdk.KEY_k and state & Gdk.ModifierType.CONTROL_MASK:
            self.open()
            return True
        return False

    # ------------------------------------------------------------------ build
    def _build(self):
        self.dialog = Gtk.Window(transient_for=self.window, modal=True, title="Buscar ajustes", hide_on_close=True)
        self.dialog.add_css_class("bocchi-tweaks-win")
        self.dialog.set_default_size(min(580, self.window.get_width() or 580), 440)
        box = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=10)
        box.set_margin_top(14)
        box.set_margin_bottom(14)
        box.set_margin_start(14)
        box.set_margin_end(14)
        self.entry = Gtk.SearchEntry(placeholder_text="Buscar ajuste, página ou painel do GNOME")
        self.entry.connect("search-changed", lambda *_a: self._refresh())
        box.append(self.entry)

        self.empty = Gtk.Label(label="Digite para buscar ajustes", wrap=True)
        self.empty.add_css_class("bocchi-sub")
        box.append(self.empty)
        self.list = Gtk.ListBox(selection_mode=Gtk.SelectionMode.SINGLE)
        self.list.add_css_class("bocchi-card")
        self.list.add_css_class("bocchi-results-list")
        self.list.connect("row-activated", lambda *_a: self._activate_selected())
        scroller = Gtk.ScrolledWindow(child=self.list, vexpand=True, hscrollbar_policy=Gtk.PolicyType.NEVER)
        box.append(scroller)

        hint = Gtk.Label(label=HINT, xalign=0)
        hint.add_css_class("bocchi-sub")
        box.append(hint)
        self.dialog.set_child(box)

        keys = Gtk.EventControllerKey()
        keys.set_propagation_phase(Gtk.PropagationPhase.CAPTURE)
        keys.connect("key-pressed", self._on_key)
        self.dialog.add_controller(keys)

    def _row(self, item):
        row = Gtk.ListBoxRow()
        box = Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL, spacing=10)
        icon = list_icon("preferences-system-symbolic" if item.get("panel") else "go-next-symbolic")
        text = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=2, hexpand=True, valign=Gtk.Align.CENTER)
        title = Gtk.Label(label=item["title"], xalign=0, wrap=True, wrap_mode=Pango.WrapMode.WORD_CHAR)
        title.add_css_class("bocchi-list-title")
        text.append(title)
        if item.get("subtitle"):
            sub = Gtk.Label(label=item["subtitle"], xalign=0, wrap=True, wrap_mode=Pango.WrapMode.WORD_CHAR)
            sub.add_css_class("bocchi-list-subtitle")
            text.append(sub)
        origin = Gtk.Label(label="GNOME" if item.get("panel") else "Bocchi Tweaks")
        origin.add_css_class("bocchi-sub")
        box.append(icon)
        box.append(text)
        box.append(origin)
        row.set_child(box)
        return row

    # ----------------------------------------------------------------- events
    def _refresh(self):
        self.list.remove_all()
        self._results = self.window.search_index.search(self.entry.get_text())
        for item in self._results:
            self.list.append(self._row(item))
        self.list.set_visible(bool(self._results))
        self.empty.set_visible(not self._results)
        self.empty.set_label("Nenhum ajuste encontrado" if self.entry.get_text().strip()
                             else "Digite para buscar ajustes")
        if self._results:
            self.list.select_row(self.list.get_row_at_index(0))

    def _on_key(self, _controller, keyval, _keycode, _state):
        if keyval == Gdk.KEY_Escape:
            self.dialog.close()
            return True
        if keyval in (Gdk.KEY_Down, Gdk.KEY_Up):
            row = self.list.get_selected_row()
            index = row.get_index() if row else -1
            step = 1 if keyval == Gdk.KEY_Down else -1
            target = max(0, min(index + step, len(self._results) - 1))
            self.list.select_row(self.list.get_row_at_index(target))
            return True
        if keyval in (Gdk.KEY_Return, Gdk.KEY_KP_Enter):
            self._activate_selected()
            return True
        return False

    def _activate_selected(self):
        row = self.list.get_selected_row()
        if row is None:
            return
        item = self._results[row.get_index()]
        self.dialog.close()
        if item.get("panel"):
            ok, message = open_external_panel(item["panel"])
            if not ok:
                self.window._toast(message)
            return
        reveal(self.window, item)

    def open(self, *_args):
        if self.dialog is None:
            self._build()
        self.entry.set_text("")
        self._refresh()
        self.dialog.present()
        self.entry.grab_focus()
        return True
