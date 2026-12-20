"""Window frame and title-bar button controls shared by Aparência and Janelas.

The card is built once here so both pages show the same controls without
duplicating code: the active window frame (Contorno, Sombra suave, Sem moldura),
its outline width, the button style, the button side and the minimize/maximize
tiles. State stays in the window style and in `org.gnome.desktop.wm.preferences`.
Local changes are noted in the state service so an external value never replaces
a change that is still pending.
"""

from gi.repository import Gtk

from window_style_state import WindowStyleState

WINDOW_FRAME_ITEMS = [
    ("outline", "Contorno"),
    ("shadow", "Sombra suave"),
    ("none", "Sem moldura"),
]

BUTTON_STYLE_ITEMS = [
    ("graphite", "Graphite"),
    ("macos", "macOS"),
    ("accent", "OKLCH"),
    ("minimal", "Minimal"),
]

BUTTON_SIDE_ITEMS = [
    ("right", "Direita"),
    ("left", "Esquerda"),
]

BORDER_WIDTH_ITEMS = [(1, "1 px"), (2, "2 px"), (3, "3 px")]


def _label(text, css_class):
    label = Gtk.Label(label=text, xalign=0.0)
    label.add_css_class(css_class)
    return label


def _row(label_text):
    row = Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL, spacing=8)
    row.append(_label(label_text, "bocchi-sub"))
    row.append(Gtk.Box(hexpand=True))
    return row


def _register(window, page, key, title, subtitle, widget, terms):
    """Register the control in the global search with an explicit page."""
    index = getattr(window, "search_index", None)
    if index is not None:
        index.register(key, title, subtitle, widget=widget, terms=terms, page=page)


def build_window_frame_card(window, *, page="windows"):
    """Return the card with the frame and title-bar button controls."""
    state = getattr(window, "_window_style_state", None) or WindowStyleState(window)
    window._window_style_state = state

    def set_style(key):
        def apply(value):
            state.note_local(key, value)
            window._set_style_value(key, value)
        return apply

    def set_side(value):
        state.note_local("side", value)
        window._set_style_value("_button_side", value)

    def set_toggle(kind, value):
        state.note_local(kind, value)
        window._on_button_toggle(kind, value)

    card, inner = window._make_card(spacing=10, pad=14)
    inner.append(_label("Janelas", "bocchi-title"))
    inner.append(_label("Moldura da janela ativa", "bocchi-sub"))

    frame_seg, _ = window._make_seg_group(
        WINDOW_FRAME_ITEMS, window.style["window_frame"], set_style("window_frame"),
        registry_key="window_frame", fill=True,
    )
    inner.append(frame_seg)
    _register(window, page, "window-frame", "Moldura da janela",
              "Contorno, sombra suave ou sem moldura", frame_seg,
              ("moldura", "contorno", "sombra", "borda", "janela", "frame"))

    width_row = _row("Espessura do contorno")
    width_seg, _ = window._make_seg_group(
        BORDER_WIDTH_ITEMS, int(window.style["border_width"]), set_style("border_width"),
        registry_key="border_width",
    )
    width_row.append(width_seg)
    inner.append(width_row)
    window._border_width_rows.append(width_row)
    _register(window, page, "window-border-width", "Espessura do contorno",
              "Largura da borda quando a moldura é Contorno", width_seg,
              ("espessura", "contorno", "borda", "px", "moldura"))

    style_row = _row("Estilo dos botões")
    style_seg, _ = window._make_seg_group(
        BUTTON_STYLE_ITEMS, window.style["window_buttons"], set_style("window_buttons"),
        registry_key="window_buttons",
    )
    style_row.append(style_seg)
    inner.append(style_row)
    _register(window, page, "window-buttons-style", "Estilo dos botões",
              "Graphite, macOS, OKLCH ou Minimal", style_seg,
              ("botoes", "estilo", "titulo", "janela"))

    side_row = _row("Posição")
    side_seg, _ = window._make_seg_group(
        BUTTON_SIDE_ITEMS, window.buttons["side"], set_side,
        registry_key="_button_side",
    )
    side_row.append(side_seg)
    inner.append(side_row)
    _register(window, page, "window-buttons-side", "Posição dos botões",
              "Botões da barra de título à direita ou à esquerda", side_seg,
              ("posicao", "botoes", "direita", "esquerda", "titulo"))

    grid = Gtk.Grid(column_spacing=8, column_homogeneous=True, hexpand=True)
    min_tile, set_min, _ = window._make_toggle_tile(
        "window-minimize-symbolic", "Minimizar", "Na barra de título",
        window.buttons["minimize"], lambda value: set_toggle("minimize", value),
        inner_style=True, vertical=True,
    )
    max_tile, set_max, _ = window._make_toggle_tile(
        "window-maximize-symbolic", "Maximizar", "Na barra de título",
        window.buttons["maximize"], lambda value: set_toggle("maximize", value),
        inner_style=True, vertical=True,
    )
    grid.attach(min_tile, 0, 0, 1, 1)
    grid.attach(max_tile, 1, 0, 1, 1)
    inner.append(grid)
    window._btn_min_setters.append(set_min)
    window._btn_max_setters.append(set_max)
    _register(window, page, "window-buttons-toggles", "Minimizar e Maximizar",
              "Botões visíveis na barra de título", min_tile,
              ("minimizar", "maximizar", "botoes", "titulo"))
    return card
