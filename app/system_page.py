"""Sistema page of Bocchi Tweaks.

Each row names a GNOME Settings panel and opens it right away through
`gnome-control-center`; the page itself stays inside Bocchi Tweaks. Every
destination is registered for the global search, so `escala` also finds **Tela**.
"""

import shutil

from gi.repository import Gtk

from nav_routes import CONTROL_CENTER, EXTERNAL_PANELS, open_external_panel

SUBTITLE = "Abre o painel correspondente das Configurações do GNOME"


class SystemPage(Gtk.Box):
    def __init__(self, window):
        super().__init__(orientation=Gtk.Orientation.VERTICAL, spacing=12)
        self.window = window
        self._build_hero()
        self._build_panels()

    def _build_hero(self):
        card, content = self.window._make_card(hero=True, spacing=8, pad=18)
        title = Gtk.Label(label="Sistema", xalign=0)
        title.add_css_class("bocchi-hero-title")
        content.append(title)
        subtitle = Gtk.Label(label="Tela, som, energia e dispositivos do GNOME", xalign=0)
        subtitle.add_css_class("bocchi-sub")
        content.append(subtitle)
        self.append(card)

    def _build_panels(self):
        available = shutil.which(CONTROL_CENTER) is not None
        card, content = self.window._make_card(spacing=12)
        grid = Gtk.Grid(column_spacing=10, row_spacing=10, column_homogeneous=True, hexpand=True)
        for index, (panel, label, icon_name, terms) in enumerate(EXTERNAL_PANELS):
            button = self._panel_button(panel, label, icon_name, available)
            grid.attach(button, index % 2, index // 2, 1, 1)
            self._register(panel, label, icon_name, terms, button)
        content.append(grid)
        if not available:
            note = Gtk.Label(label=f"{CONTROL_CENTER} não encontrado nesta sessão.", xalign=0, wrap=True)
            note.add_css_class("bocchi-sub")
            content.append(note)
        self.append(card)

    def _panel_button(self, panel, label, icon_name, available):
        button = Gtk.Button(hexpand=True)
        button.add_css_class("bocchi-tile")
        button.set_sensitive(available)
        button.set_tooltip_text(f"Abrir {label} nas Configurações do GNOME")
        row = Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL, spacing=10, hexpand=True)
        row.set_margin_top(11)
        row.set_margin_bottom(11)
        row.set_margin_start(12)
        row.set_margin_end(12)
        icon = Gtk.Image.new_from_icon_name(icon_name)
        icon.set_pixel_size(18)
        text = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=2, hexpand=True,
                       valign=Gtk.Align.CENTER)
        text.append(Gtk.Label(label=label, xalign=0))
        sub = Gtk.Label(label="Configurações do GNOME", xalign=0)
        sub.add_css_class("bocchi-sub")
        text.append(sub)
        out = Gtk.Image.new_from_icon_name("go-jump-symbolic")
        out.set_pixel_size(14)
        out.add_css_class("bocchi-accent-text")
        row.append(icon)
        row.append(text)
        row.append(out)
        button.set_child(row)
        button.connect("clicked", lambda _b, p=panel, name=label: self._open(p, name))
        return button

    def _register(self, panel, label, icon_name, terms, widget):
        index = getattr(self.window, "search_index", None)
        if index is not None:
            index.register(f"panel:{panel}", label, "Configurações do GNOME", widget=widget,
                           panel=panel, page="system", terms=tuple(terms) + ("gnome", "configuracoes"))

    def _open(self, panel, label):
        ok, message = open_external_panel(panel)
        self.window._toast(message if not ok else f"{label} aberto nas Configurações do GNOME")
