"""Expose existing Bento control headings to global search without copying UI."""

from gi.repository import Gtk
from nav_routes import ROUTES, normalize

SYNONYMS = {
    "blur": "desfoque vidro fosco transparencia",
    "painel": "barra superior shell",
    "wallpaper": "papel parede fundo imagem",
    "login": "gdm bloqueio",
    "cor": "paleta acento tema",
    "notificacao": "alerta aviso",
    "clima": "tempo temperatura",
    "fonte": "tipografia letra",
}
EXTRA_LABELS = {
    "Polaridade", "Estilo dos botões", "Espessura do contorno",
    "Posição", "Formato da barra e superfície",
}


def walk(widget):
    yield widget
    child = widget.get_first_child()
    while child is not None:
        yield from walk(child)
        child = child.get_next_sibling()


def register_existing_controls(window):
    """Index stable headings and their containing controls on legacy pages."""
    for page in ("home", "colors", "appearance", "modules", "carousel", "apps"):
        child = window.stack.get_child_by_name(page)
        seen = set()
        for number, label in enumerate(walk(child)):
            if not isinstance(label, Gtk.Label):
                continue
            title = label.get_text().strip()
            if not title or title in seen:
                continue
            if not label.has_css_class("bocchi-title") and title not in EXTRA_LABELS:
                continue
            seen.add(title)
            target = label.get_parent() or label
            ancestor = target
            while ancestor is not child and ancestor is not None:
                if isinstance(ancestor, Gtk.Button):
                    target = ancestor
                    break
                if ancestor.has_css_class("bocchi-card"):
                    break
                ancestor = ancestor.get_parent()
            terms = " ".join(value for key, value in SYNONYMS.items()
                             if key in normalize(title))
            window.search_index.register(
                f"legacy:{page}:{number}", title, ROUTES[page][0],
                page=page, widget=target, terms=(terms,),
            )
