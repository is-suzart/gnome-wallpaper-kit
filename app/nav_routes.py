"""Routes, search index and GNOME destinations for Bocchi Tweaks (no UI code).

The sidebar groups, the stable `--tab` routes with their aliases and the search
terms live here so navigation, search and the Sistema page share one registry.
Search normalises accents and case, so `escala` finds both **Escala do texto**
(Fontes) and **Tela** (Sistema).
"""

import shutil
import subprocess
import unicodedata

# (key, label, icon)
ROUTES = {
    "home": ("Início", "view-grid-symbolic"),
    "colors": ("Cores", "color-select-symbolic"),
    "appearance": ("Aparência", "applications-graphics-symbolic"),
    "fonts": ("Fontes", "font-x-generic-symbolic"),
    "windows": ("Janelas", "focus-windows-symbolic"),
    "carousel": ("Carrossel", "preferences-desktop-wallpaper-symbolic"),
    "modules": ("Módulos", "application-x-addon-symbolic"),
    "apps": ("Integrações", "applications-utilities-symbolic"),
    "system": ("Sistema", "preferences-system-symbolic"),
    "profile": ("Meu perfil", "avatar-default-symbolic"),
}
ROUTE_KEYS = tuple(ROUTES)

# Sidebar: (group label, [route keys]) plus the footer entry.
NAV_GROUPS = (
    ("Personalização", ("appearance", "fonts", "windows", "carousel")),
    ("Bocchi Box", ("modules", "apps")),
    ("Sistema", ("system",)),
)
NAV_FOOTER = ("profile",)

# Existing pages and their old names keep working.
ROUTE_ALIASES = {
    "inicio": "home", "home": "home",
    "cores": "colors", "color": "colors", "colors": "colors",
    "aparencia": "appearance", "appearance": "appearance",
    "fontes": "fonts", "font": "fonts", "tipografia": "fonts", "fonts": "fonts",
    "janelas": "windows", "window": "windows", "windows": "windows",
    "carrossel": "carousel", "carousel": "carousel",
    "modulos": "modules", "modules": "modules",
    "integracoes": "apps", "apps": "apps",
    "sistema": "system", "system": "system",
    "perfil": "profile", "profile": "profile",
}

# (system page key and GNOME panel id, label, icon, search terms)
SYSTEM_PANELS = (
    ("display", "Tela", "video-display-symbolic",
     ("tela", "monitor", "resolucao", "escala", "luz noturna", "display")),
    ("sound", "Som", "audio-volume-high-symbolic", ("som", "audio", "volume", "saida", "microfone")),
    ("power", "Energia", "battery-symbolic", ("energia", "bateria", "suspensao")),
    ("keyboard", "Teclado", "input-keyboard-symbolic", ("teclado", "atalho", "layout", "tecla")),
    ("mouse", "Mouse e touchpad", "input-mouse-symbolic", ("mouse", "rato", "ponteiro", "touchpad", "rolagem")),
    ("notifications", "Notificações", "preferences-system-notifications-symbolic",
     ("notificacoes", "alerta", "nao perturbe", "avisos")),
    ("wifi", "Wi-Fi", "network-wireless-symbolic", ("wifi", "rede", "wireless", "internet")),
    ("bluetooth", "Bluetooth", "bluetooth-symbolic", ("bluetooth", "fone", "parear")),
)
CONTROL_CENTER = "gnome-control-center"


def normalize(text):
    """Lowercase, accent-free form used for every comparison."""
    base = unicodedata.normalize("NFD", str(text or ""))
    return "".join(ch for ch in base if unicodedata.category(ch) != "Mn").lower().strip()


def resolve_route(name):
    """Return the canonical route key for `name`, or None when unknown."""
    return ROUTE_ALIASES.get(normalize(name)) if name else None


def open_external_panel(panel):
    """Open a GNOME Settings panel; returns `(ok, message)`."""
    binary = shutil.which(CONTROL_CENTER)
    if not binary:
        return False, f"{CONTROL_CENTER} não encontrado nesta sessão"
    try:
        subprocess.Popen([binary, panel], start_new_session=True)
    except OSError as err:  # pragma: no cover - depends on the session
        return False, str(err)
    return True, ""


class SearchIndex:
    """Registry of searchable entries: pages, controls and GNOME panels."""

    def __init__(self):
        self._entries = {}
        self._order = 0
        for key, (label, _icon) in ROUTES.items():
            self.register(f"page:{key}", label, "Página do Bocchi Tweaks", page=key,
                          terms=("pagina", "bocchi tweaks"))

    def register(self, key, title, subtitle="", *, page=None, widget=None, panel=None, terms=(), activate=None):
        """Add or replace one entry; `page` navigates, `panel` opens GNOME."""
        haystack = " ".join([title, subtitle, " ".join(terms), page or "", panel or ""])
        self._entries[key] = {
            "id": key, "title": title, "subtitle": subtitle, "page": page,
            "widget": widget, "panel": panel, "terms": tuple(terms), "activate": activate,
            "_hay": normalize(haystack), "_title": normalize(title),
            "_terms": normalize(" ".join(terms)), "_order": self._order,
        }
        self._order += 1

    def unregister(self, key):
        self._entries.pop(key, None)

    def search(self, query, limit=14):
        """Entries matching every token, best match first."""
        tokens = normalize(query).split()
        if not tokens:
            return []
        found = []
        for entry in self._entries.values():
            if not all(token in entry["_hay"] for token in tokens):
                continue
            score = 0
            if entry["_title"] == " ".join(tokens):
                score += 6
            if entry["_title"].startswith(tokens[0]):
                score += 3
            if any(token in entry["_terms"] for token in tokens):
                score += 2
            if tokens[0] in entry["_title"]:
                score += 1
            found.append((-score, entry["_order"], entry))
        found.sort(key=lambda item: (item[0], item[1]))
        return [item[2] for item in found[:limit]]
