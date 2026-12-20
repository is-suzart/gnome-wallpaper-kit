"""Fonts page of Bocchi Tweaks.

Interface, document and monospace fonts plus the text scale, with a live
preview. The page reads and writes GSettings only through `FontsSettings`.
"""

from gi.repository import Adw, Gtk

from fonts_preview import FontsPreview
from fonts_settings import (
    FONT_KEYS, MAX_SCALE, MIN_SCALE, SCALE_KEY, FontsSettings,
    join_font, list_families, split_font,
)

ROWS = (
    ("font-name", "Fonte da interface", "Títulos, menus e controles"),
    ("document-font-name", "Fonte de documentos", "Textos longos e leitura"),
    ("monospace-font-name", "Fonte monoespaçada", "Código e terminal"),
)
SIZE_MIN, SIZE_MAX = 6, 48


class FontsPage(Gtk.Box):
    def __init__(self, window, settings=None):
        super().__init__(orientation=Gtk.Orientation.VERTICAL, spacing=12)
        self.window = window
        self.settings = settings or FontsSettings()
        self._families = list_families()
        self._rows = {}
        self._syncing = False
        self._watching = False

        card, content = window._make_card(hero=True, spacing=8, pad=18)
        title = Gtk.Label(label="Fontes", xalign=0)
        title.add_css_class("bocchi-hero-title")
        content.append(title)
        subtitle = Gtk.Label(label="Tipografia da sessão e escala do texto", xalign=0)
        subtitle.add_css_class("bocchi-sub")
        content.append(subtitle)
        reset = window._make_pill_button(
            "Restaurar padrões", icon_name="edit-undo-symbolic", on_click=self._reset_page,
        )
        reset.set_halign(Gtk.Align.START)
        content.append(reset)
        self.append(card)

        card, content = window._make_card(spacing=12)
        group = Adw.PreferencesGroup(title="Tipografia")
        for key, row_title, row_subtitle in ROWS:
            group.add(self._build_font_row(key, row_title, row_subtitle))
        content.append(group)
        self.append(card)

        card, content = window._make_card(spacing=12)
        scale_group = Adw.PreferencesGroup()
        scale_group.add(self._build_scale_row())
        content.append(scale_group)
        self.append(card)

        card, content = window._make_card(spacing=12)
        preview_title = Gtk.Label(label="Prévia ao vivo", xalign=0)
        preview_title.add_css_class("bocchi-hero-title")
        content.append(preview_title)
        self.preview = FontsPreview()
        content.append(self.preview)
        self.append(card)

        self._sync_all()
        self.connect("map", self._on_map)

    # ------------------------------------------------------------------ build
    def _build_font_row(self, key, title, subtitle):
        row = Adw.ComboRow(title=title, subtitle=subtitle, model=Gtk.StringList.new(self._families))
        size = Gtk.SpinButton(
            adjustment=Gtk.Adjustment(lower=SIZE_MIN, upper=SIZE_MAX, step_increment=0.5, value=11),
            digits=1,
            valign=Gtk.Align.CENTER,
        )
        size.update_property([Gtk.AccessibleProperty.LABEL], [f"Tamanho de {title}"])
        row.add_suffix(size)
        row.connect("notify::selected", lambda *_a, k=key: self._write_font(k))
        size.connect("value-changed", lambda *_a, k=key: self._write_font(k))
        self._rows[key] = (row, size)
        index = getattr(self.window, "search_index", None)
        if index is not None:
            index.register(key, title, subtitle, page="fonts", widget=row,
                           terms=("fonte", "fontes", "tipografia", "tamanho", key))
        return row

    def _build_scale_row(self):
        row = Adw.ActionRow(title="Escala do texto", subtitle="Aplica-se a todo o sistema")
        self.scale = Gtk.Scale.new_with_range(Gtk.Orientation.HORIZONTAL, MIN_SCALE, MAX_SCALE, 0.05)
        self.scale.set_hexpand(True)
        self.scale.set_draw_value(False)
        self.scale.set_valign(Gtk.Align.CENTER)
        self.scale.update_property([Gtk.AccessibleProperty.LABEL], ["Escala do texto"])
        self.scale_value = Gtk.Label(label="100%", valign=Gtk.Align.CENTER)
        self.scale.connect("value-changed", lambda *_a: self._write_scale())
        row.add_suffix(self.scale)
        row.add_suffix(self.scale_value)
        return row

    # ------------------------------------------------------------------- sync
    def _sync_all(self):
        self._sync_controls()
        self._sync_preview()

    def _sync_controls(self):
        self._syncing = True
        try:
            for key, (row, size) in self._rows.items():
                family, point = split_font(self.settings.get(key))
                index = self._family_index(row, family)
                row.set_selected(index)
                size.set_value(min(SIZE_MAX, max(SIZE_MIN, point)))
            scale = self.settings.get(SCALE_KEY)
            self.scale.set_value(scale)
            self.scale_value.set_label(f"{round(scale * 100)}%")
        finally:
            self._syncing = False

    def _family_index(self, row, family):
        model = row.get_model()
        names = [model.get_string(i) for i in range(model.get_n_items())]
        if family not in names:
            row.get_model().append(family)
            names.append(family)
        return names.index(family)

    def _sync_preview(self):
        snapshot = self.settings.snapshot()
        self.preview.apply(snapshot, snapshot[SCALE_KEY])

    # ------------------------------------------------------------------ write
    def _write_font(self, key):
        if self._syncing:
            return
        row, size = self._rows[key]
        family = row.get_model().get_string(row.get_selected()) or self._families[0]
        self.settings.set(key, join_font(family, size.get_value()))
        self._sync_preview()

    def _write_scale(self):
        if self._syncing:
            return
        value = self.settings.set(SCALE_KEY, self.scale.get_value())
        self.scale_value.set_label(f"{round(value * 100)}%")
        self._sync_preview()

    def _reset_page(self, *_args):
        self.settings.reset_page()
        self._sync_all()

    # ------------------------------------------------------------------ watch
    def _on_map(self, *_args):
        if not self._watching:
            self.settings.connect_changed(self._on_external_change)
            self._watching = True
        self._sync_all()

    def _on_external_change(self, _key):
        """A change made outside the page: refresh controls without writing back."""
        self._sync_all()
