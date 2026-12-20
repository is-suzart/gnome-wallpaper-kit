"""Live preview for the Fonts page.

The preview only renders what it is given: it never reads or writes GSettings.
"""

from gi.repository import Gtk, Pango

from fonts_settings import FONT_KEYS, split_font

SAMPLES = (
    ("font-name", "Interface", "Configurações, abas e menus do sistema."),
    ("document-font-name", "Documentos", "Texto longo de leitura: a página mostra o corpo do documento."),
    ("monospace-font-name", "Código", "def bento(card): return card  # 0123"),
)
MIN_PREVIEW_SIZE = 4.0


class FontsPreview(Gtk.Box):
    """Three sample lines, one per font role, scaled by the text scale."""

    def __init__(self):
        super().__init__(orientation=Gtk.Orientation.VERTICAL, spacing=10)
        self._labels = {}
        for key, title, sample in SAMPLES:
            row = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=2)
            caption = Gtk.Label(label=title, xalign=0)
            caption.add_css_class("bocchi-sub")
            body = Gtk.Label(label=sample, xalign=0, wrap=True)
            row.append(caption)
            row.append(body)
            self._labels[key] = body
            self.append(row)
        self.apply({key: "Sans 11" for key in FONT_KEYS}, 1.0)

    def apply(self, fonts, scale=1.0):
        """Render `fonts` (key -> GSettings font string) at `scale`."""
        for key, label in self._labels.items():
            label.set_attributes(self._attributes(fonts.get(key, ""), scale))

    @staticmethod
    def _attributes(font_value, scale):
        family, size = split_font(font_value)
        description = Pango.FontDescription.from_string(family)
        size = max(MIN_PREVIEW_SIZE, float(size) * float(scale))
        description.set_size(int(size * Pango.SCALE))
        attributes = Pango.AttrList()
        attributes.insert(Pango.attr_font_desc_new(description))
        return attributes
