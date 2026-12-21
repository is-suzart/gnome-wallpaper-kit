"""Input sources of `org.gnome.desktop.input-sources` and XKB layout names (no UI).

Adding, removing and reordering only writes the `sources` list: gnome-shell
rebuilds its indicator from that key and keeps the most recently used order on
its own, so nothing here touches `current` or `mru-sources`.
"""

import gettext
from typing import NamedTuple
import xml.etree.ElementTree as ET

from gi.repository import GLib

from bocchi_settings import has_key, settings_for

SCHEMA = "org.gnome.desktop.input-sources"
SOURCES_KEY = "sources"
XKB = "xkb"
RULES = ("/usr/share/X11/xkb/rules/evdev.xml", "/usr/share/X11/xkb/rules/base.xml")
XKB_DOMAIN = "xkeyboard-config"


class InputSource(NamedTuple):
    """One entry of the list: its GSettings pair plus how the page shows it."""

    type: str
    id: str
    name: str
    detail: str


def parse_rules(text):
    """`{layout id: (description, short name)}` from an XKB rules registry."""
    root = ET.fromstring(text)
    names = {}
    for layout in root.findall("layoutList/layout"):
        item = layout.find("configItem")
        if item is None:
            continue
        layout_id = item.findtext("name")
        if not layout_id:
            continue
        names[layout_id] = (item.findtext("description") or layout_id,
                            item.findtext("shortDescription") or "")
        for variant in layout.findall("variantList/variant"):
            variant_item = variant.find("configItem")
            if variant_item is None:
                continue
            variant_id = variant_item.findtext("name")
            if variant_id:
                names[f"{layout_id}+{variant_id}"] = (
                    variant_item.findtext("description") or variant_id,
                    variant_item.findtext("shortDescription") or "",
                )
    return names


def _gnome_desktop_names():
    """Names from libgnome-desktop, the source gnome-control-center uses."""
    import gi

    try:
        gi.require_version("GnomeDesktop", "4.0")
        from gi.repository import GnomeDesktop
    except (ImportError, ValueError):
        return None
    info = GnomeDesktop.XkbInfo()
    names = {}
    for layout_id in info.get_all_layouts():
        result = info.get_layout_info(layout_id)
        found, display_name, short_name = result[0], result[1], result[2]
        if found and display_name:
            names[layout_id] = (display_name, short_name or "")
    return names or None


def _rules_names():
    """Names read from the installed XKB rules when libgnome-desktop is absent."""
    for path in RULES:
        try:
            with open(path, encoding="utf-8") as handle:
                return parse_rules(handle.read())
        except (OSError, ET.ParseError):
            continue
    return None


class LayoutCatalog:
    """Display names for XKB layouts and variants, translated like GNOME does."""

    def __init__(self, loader=None):
        self._loader = loader
        self._names = None

    def names(self):
        """`{layout id: (display name, short name)}` for every known layout."""
        if self._names is None:
            if self._loader is not None:
                raw = self._loader()
            else:
                raw = _gnome_desktop_names() or _rules_names()
            self._names = {
                layout_id: (gettext.dgettext(XKB_DOMAIN, name), short)
                for layout_id, (name, short) in (raw or {}).items()
            }
        return self._names

    def describe(self, layout_id):
        """`(display name, short name)` of one layout id, or None when unknown."""
        return self.names().get(layout_id)


class InputSources:
    """The `sources` list with add, remove and reorder operations."""

    def __init__(self, settings=None, catalog=None):
        self.settings = settings if settings is not None else settings_for(SCHEMA)
        self.catalog = catalog or LayoutCatalog()

    @property
    def available(self):
        return has_key(self.settings, SOURCES_KEY)

    @property
    def writable(self):
        return self.available and self.settings.is_writable(SOURCES_KEY)

    def raw(self):
        """The list as `(type, id)` pairs, in display order."""
        if not self.available:
            return []
        return [tuple(item) for item in self.settings.get_value(SOURCES_KEY).unpack()]

    def entries(self):
        """Every source with the name and detail the page shows."""
        entries = []
        for source_type, source_id in self.raw():
            if source_type == XKB:
                described = self.catalog.describe(source_id)
                name = described[0] if described else source_id
                detail = f"Layout do teclado · {source_id}"
            else:
                name = source_id
                detail = f"Método de entrada · {source_type}"
            entries.append(InputSource(source_type, source_id, name, detail))
        return entries

    def add(self, source_type, source_id):
        """Append a source; returns False when it is already listed or locked."""
        sources = self.raw()
        if (source_type, source_id) in sources:
            return False
        return self._commit(sources + [(source_type, source_id)])

    def remove(self, index):
        """Remove one source; the last remaining source cannot be removed."""
        sources = self.raw()
        if len(sources) <= 1 or not 0 <= index < len(sources):
            return False
        del sources[index]
        return self._commit(sources)

    def move(self, index, delta):
        """Move one source by `delta` positions, keeping the others in place."""
        sources = self.raw()
        target = index + delta
        if not (0 <= index < len(sources) and 0 <= target < len(sources)):
            return False
        sources[index], sources[target] = sources[target], sources[index]
        return self._commit(sources)

    def _commit(self, sources):
        if not self.writable:
            return False
        return bool(self.settings.set_value(SOURCES_KEY, GLib.Variant("a(ss)", sources)))
