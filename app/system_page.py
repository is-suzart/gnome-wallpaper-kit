"""Native system controls and links to the remaining GNOME settings."""

import shutil

from gi.repository import Adw, Gtk

from bluetooth_page import BluetoothPane
from bocchi_grouped_list import BentoPreferencesGroup, GroupedList, ListGroup, list_icon
from input_page import KeyboardPane, PointerPane
from nav_routes import CONTROL_CENTER, SYSTEM_PANELS, open_external_panel
from notifications_page import NotificationsPane
from shortcuts_page import ShortcutsPane
from sound_page import SoundPane
from system_controls import DisplayPane, PowerPane
from wifi_page import WifiPane

NATIVE_PANELS = {
    "display": ("Monitores e Luz noturna", (
        ("displays", "Monitores", ("resolução", "escala", "taxa de atualização")),
        ("night-light-enabled", "Luz noturna", ("temperatura", "horário")),
    )),
    "sound": ("Dispositivos, volume e microfone", (
        ("sink-device", "Dispositivo de saída", ("alto-falante", "fones")),
        ("sink-volume", "Volume da saída", ("som",)),
        ("source-device", "Dispositivo de entrada", ("microfone",)),
        ("source-volume", "Volume do microfone", ("entrada",)),
    )),
    "power": ("Perfis e suspensão automática", (
        ("power-profile", "Perfil de energia", ("economia", "desempenho")),
        ("sleep-inactive-ac-timeout", "Suspender na tomada", ("suspensão",)),
        ("sleep-inactive-battery-timeout", "Suspender na bateria", ("suspensão",)),
    )),
    "keyboard": ("Fontes de entrada, atalhos e repetição", ()),
    "mouse": ("Velocidade, cliques e rolagem", ()),
    "notifications": ("Não perturbe e ajustes por app", (
        ("show-banners", "Não perturbe", ("banners", "silenciar", "alertas")),
        ("notification-apps", "Notificações por aplicativo", ("avisos", "som")),
    )),
    "wifi": ("Redes salvas e próximas", (
        ("wifi-enabled", "Ativar Wi-Fi", ("adaptador", "rede sem fio")),
        ("wifi-scan", "Buscar redes", ("scan", "redes próximas")),
        ("wifi-saved", "Redes salvas", ("conectar", "desconectar")),
    )),
    "bluetooth": ("Adaptadores e dispositivos pareados", (
        ("bluetooth-enabled", "Adaptadores Bluetooth", ("ligar", "desligar")),
        ("bluetooth-paired", "Dispositivos pareados", ("conectar", "desconectar", "fone")),
    )),
}

ADVANCED_PANELS = {
    "display": ("Configuração avançada de monitores", "Resolução, escala e posição"),
    "keyboard": ("Leiautes e atalhos do teclado", "Fontes de entrada e atalhos globais"),
    "wifi": ("Adicionar uma rede", "Senhas, rede oculta e configurações avançadas"),
    "bluetooth": ("Parear um novo dispositivo", "Descoberta e pareamento Bluetooth"),
}

SYSTEM_GROUPS = (
    (("Dispositivos", ("display", "sound", "keyboard", "mouse")),),
    (("Conexões", ("wifi", "bluetooth")), ("Sessão", ("power", "notifications"))),
)


class SystemPage(Gtk.Box):
    def __init__(self, window):
        super().__init__(orientation=Gtk.Orientation.VERTICAL, spacing=12)
        self.window = window
        self._center_available = shutil.which(CONTROL_CENTER) is not None
        self.stack = Gtk.Stack(hhomogeneous=False, vhomogeneous=False)
        self.append(self.stack)

        home = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=12)
        heading = self._header("Sistema", "Dispositivos, conexões e preferências da sessão",
                               icon_name="preferences-system-symbolic")
        home.append(heading)
        window.search_index.register(
            "page:system", "Sistema", "Página do Bocchi Tweaks", page="system", widget=heading,
            activate=lambda: self.open_panel("overview"),
        )
        self.stack.add_named(home, "overview")
        native = GroupedList()
        home.append(native)
        self._build_overview(native)
        self._build_shortcuts_page()

    def _build_overview(self, native):
        window = self.window
        notify = window._toast
        panes = {
            "display": DisplayPane(),
            "sound": SoundPane(notify),
            "power": PowerPane(notify),
            "keyboard": KeyboardPane(notify),
            "mouse": PointerPane(),
            "notifications": NotificationsPane(),
            "wifi": WifiPane(notify),
            "bluetooth": BluetoothPane(notify),
        }
        panels = {key: (title, icon, terms) for key, title, icon, terms in SYSTEM_PANELS}
        for column in SYSTEM_GROUPS:
            groups = []
            for group_title, keys in column:
                group = ListGroup(group_title)
                group.set_vexpand(len(column) == 1)
                groups.append(group)
                for key in keys:
                    title, icon, terms = panels[key]
                    subtitle, controls = NATIVE_PANELS[key]
                    group.add_destination(title, subtitle, icon, lambda name=key: self.open_panel(name))
                    self._add_pane(key, title, icon, subtitle, terms, controls, panes[key])
            native.add_column(*groups)

    def _header(self, title, subtitle, *, back=False, icon_name=None, back_label="Sistema", back_to="overview"):
        card, content = self.window._make_card(hero=True, spacing=8, pad=18)
        if icon_name:
            hero = Gtk.Box(spacing=12)
            hero.append(self.window._make_icon_badge(icon_name, hero=True))
            text = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=4, valign=Gtk.Align.CENTER)
            hero.append(text)
            content.append(hero)
            content = text
        heading = Gtk.Box(spacing=10)
        if back:
            button = Gtk.Button(icon_name="go-previous-symbolic", tooltip_text=f"Voltar para {back_label}",
                                valign=Gtk.Align.CENTER)
            button.add_css_class("bocchi-circle-btn")
            button.update_property([Gtk.AccessibleProperty.LABEL], [f"Voltar para {back_label}"])
            button.connect("clicked", lambda *_: self.open_panel(back_to))
            heading.append(button)
        label = Gtk.Label(label=title, xalign=0, wrap=True, hexpand=True)
        label.add_css_class("bocchi-hero-title")
        heading.append(label)
        content.append(heading)
        summary = Gtk.Label(label=subtitle, xalign=0, wrap=True)
        summary.add_css_class("bocchi-sub")
        content.append(summary)
        return card

    @staticmethod
    def _destination(title, subtitle, icon, arrow, activate):
        row = Adw.ActionRow(title=title, subtitle=subtitle, activatable=True)
        row.add_prefix(list_icon(icon))
        trailing = Gtk.Image.new_from_icon_name(arrow)
        trailing.add_css_class("bocchi-list-arrow")
        row.add_suffix(trailing)
        row.connect("activated", lambda *_: activate())
        return row

    def _external(self, key, title, icon, subtitle="Abre nas Configurações do GNOME"):
        def open_panel():
            ok, message = open_external_panel(key)
            if not ok:
                self.window._toast(message)

        row = self._destination(title, subtitle, icon, "go-jump-symbolic", open_panel)
        row.set_sensitive(self._center_available)
        return row

    def _add_pane(self, key, title, icon, subtitle, terms, controls, pane):
        page = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=16)
        heading = self._header(title, subtitle, back=True)
        page.append(heading)
        page.append(pane)
        if key in ADVANCED_PANELS and self._center_available:
            advanced_title, details = ADVANCED_PANELS[key]
            options = BentoPreferencesGroup(title="Configurações do GNOME")
            options.add(self._external(key, advanced_title, icon, details))
            page.append(options)
            self.window.search_index.register(f"panel:{key}", advanced_title, "Configurações do GNOME",
                                              panel=key, page="system")
        self.stack.add_named(page, key)

        def activate():
            self.open_panel(key)

        index = self.window.search_index
        index.register(f"system:{key}", title, "Sistema", page="system",
                       widget=heading, terms=terms, activate=activate)
        if key == "keyboard":
            self._add_shortcuts_entry(pane, title)
            repeat = ("repeat", "delay", "repeat-interval")
            extra = {"sources": ("leiaute", "layout", "idioma", "fonte de entrada")}
            controls = [
                (name, row.get_title(), extra.get(name, ("repetição", "tecla") if name in repeat else ()))
                for name, row in pane.controls.items()
            ]
        elif key == "mouse":
            controls = []
            for name, row in pane.controls.items():
                device = name.partition(":")[0].capitalize()
                controls.append((name, f"{row.get_title()} · {device}", (device,)))
        for field, label, field_terms in controls:
            row = pane.controls.get(field)
            if row is not None:
                index.register(f"system:{key}:{field}", label, f"Sistema · {title}", page="system",
                               widget=row, terms=field_terms, activate=activate)

    def _add_shortcuts_entry(self, pane, title):
        """Row on the Teclado page that opens the shortcut editor."""
        row = self._destination(
            "Atalhos do teclado", "Combinações globais, atalhos personalizados e conflitos",
            "preferences-desktop-keyboard-symbolic", "go-next-symbolic",
            lambda: self.open_panel("keyboard-shortcuts"))
        pane.shortcut_group.add(row)
        self.window.search_index.register(
            "system:keyboard:shortcuts", "Atalhos do teclado", f"Sistema · {title}", page="system",
            widget=row, terms=("atalho", "tecla", "combinação"),
            activate=lambda: self.open_panel("keyboard-shortcuts"))

    def _build_shortcuts_page(self):
        """Subpage with every editable shortcut, reachable from Teclado and from the search."""
        page = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=16)
        page.append(self._header("Atalhos do teclado",
                                 "Combinações globais, atalhos personalizados e conflitos",
                                 back=True, back_label="Teclado", back_to="keyboard"))
        pane = ShortcutsPane(self.window._toast)
        page.append(pane)
        self.stack.add_named(page, "keyboard-shortcuts")
        index = self.window.search_index
        for name, row in pane.controls.items():
            index.register(f"system:keyboard-shortcuts:{name}", row.get_title(),
                           "Sistema · Atalhos do teclado", page="system", widget=row,
                           terms=("atalho", "tecla"),
                           activate=lambda row=row: self._reveal_shortcut(row))

    def _reveal_shortcut(self, row):
        self.open_panel("keyboard-shortcuts")
        if isinstance(row, Adw.ExpanderRow):
            row.set_expanded(True)

    def open_panel(self, key):
        self.stack.set_visible_child_name(key)
        parent = self.get_parent()
        while parent is not None and not isinstance(parent, Gtk.ScrolledWindow):
            parent = parent.get_parent()
        if parent is not None:
            adjustment = parent.get_vadjustment()
            adjustment.set_value(adjustment.get_lower())
