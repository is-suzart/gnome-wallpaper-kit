"""Native keyboard and mouse/touchpad controls backed by GSettings.

Covers the common gnome-control-center actions for "Teclado" and
"Mouse/Touchpad". Input sources are listed, added, removed and reordered here;
shortcut mappings live in shortcuts_page, which the Teclado page opens.
"""

from gi.repository import Adw, GLib, Gtk

from bocchi_settings import SettingsPane, add_action_button, has_key, settings_for
from input_chooser import SourceChooser
from input_sources import InputSources

KEYBOARD_SCHEMA = "org.gnome.desktop.peripherals.keyboard"
MOUSE_SCHEMA = "org.gnome.desktop.peripherals.mouse"
TOUCHPAD_SCHEMA = "org.gnome.desktop.peripherals.touchpad"
INTERFACE_SCHEMA = "org.gnome.desktop.interface"
UNAVAILABLE = "Opção indisponível nesta sessão."

ACCEL_LABELS = {
    "default": "Padrão do sistema",
    "flat": "Constante",
    "adaptive": "Adaptativa",
    "custom": "Personalizada",
}
SEND_EVENTS_LABELS = {
    "enabled": "Ativado",
    "disabled": "Desativado",
    "disabled-on-external-mouse": "Desativado com mouse externo",
}
HANDEDNESS_LABELS = {"right": "Destro", "left": "Canhoto", "mouse": "Seguir o mouse"}
CLICK_METHOD_LABELS = {
    "default": "Padrão do hardware",
    "none": "Desativado",
    "areas": "Áreas de clique",
    "fingers": "Clique com dedos",
}
TAP_MAP_LABELS = {
    "default": "Padrão (1 esquerdo, 2 direito, 3 meio)",
    "lrm": "1 esquerdo, 2 direito, 3 meio",
    "lmr": "1 esquerdo, 2 meio, 3 direito",
}


class _InputPane(SettingsPane):
    def enum(self, group, key, label, settings, labels, *, subtitle=None):
        if not has_key(settings, key):
            return None
        kind, nicks = settings.props.settings_schema.get_key(key).get_range().unpack()
        if kind != "enum":
            return None
        choices = [(nick, labels.get(nick, nick)) for nick in nicks]
        return self.setting_enum(group, key, label, settings, choices, subtitle=subtitle)

    def number(self, group, key, label, settings, *, lower, upper, step, subtitle=None):
        if not has_key(settings, key):
            return None
        key_type = settings.get_value(key).get_type_string()
        if key_type not in ("i", "u", "d"):
            return None
        control = self.setting_scale if key_type == "d" else self.setting_int
        return control(group, key, label, settings, lower=lower, upper=upper, step=step, subtitle=subtitle)

    @staticmethod
    def _watch(settings, key, row, *, gate=None, watch=()):
        """Grey out a row when its key is locked or a prerequisite is off."""
        if row is None or settings is None:
            return row

        def sync(*_args):
            available = settings.is_writable(key)
            if available and gate is not None:
                available = bool(gate())
            row.set_sensitive(available)
            row.set_tooltip_text(None if settings.is_writable(key) else "Opção bloqueada pelo sistema.")

        for source, dependency in watch:
            if has_key(source, dependency):
                source.connect(f"changed::{dependency}", sync)
        settings.connect(f"writable-changed::{key}", sync)
        settings.connect(f"changed::{key}", sync)
        sync()
        return row

    @staticmethod
    def _icon_button(icon_name, tooltip, activate):
        button = Gtk.Button(icon_name=icon_name, tooltip_text=tooltip, valign=Gtk.Align.CENTER)
        button.add_css_class("bocchi-icon-btn")
        button.update_property([Gtk.AccessibleProperty.LABEL], [tooltip])
        button.connect("clicked", lambda *_args: activate())
        return button

    @staticmethod
    def _describe(group, rows, text=UNAVAILABLE):
        if not any(row is not None for row in rows):
            group.set_description(text)

    def _rekey(self, old_key, new_key):
        row = self.controls.pop(old_key, None)
        if row is not None:
            self.controls[new_key] = row
        return row


class KeyboardPane(_InputPane):
    def __init__(self, notify=None):
        super().__init__()
        self._notify = notify or (lambda message: None)
        self.keyboard = settings_for(KEYBOARD_SCHEMA)
        self.interface = settings_for(INTERFACE_SCHEMA)
        self._chooser = None
        self._build_sources()
        self.shortcut_group = self.group("Atalhos")
        self._build_repeat()
        self._build_cursor()
        self._build_numlock()

    def _enabled(self, settings, key):
        return settings.get_boolean(key) if has_key(settings, key) else True

    # ---------------------------------------------------------- input sources
    def _build_sources(self):
        self.sources = InputSources()
        group = self.group("Fontes de entrada")
        self.controls["sources"] = group
        self._source_rows = []
        if not self.sources.available:
            group.set_description("Fontes de entrada indisponíveis nesta sessão.")
            return
        self._refresh_sources()
        for signal in ("changed::sources", "writable-changed::sources"):
            self.sources.settings.connect(signal, lambda *_args: self._refresh_sources())

    def _refresh_sources(self):
        """Rebuild the list so it follows changes made inside and outside the Tweaks."""
        group = self.controls["sources"]
        for row in self._source_rows:
            group.remove(row)
        self._source_rows = []
        writable = self.sources.writable
        entries = self.sources.entries()
        last = len(entries) - 1
        for index, entry in enumerate(entries):
            row = Adw.ActionRow(title=GLib.markup_escape_text(entry.name),
                                subtitle=GLib.markup_escape_text(entry.detail))
            up = self._icon_button("go-up-symbolic", "Mover para cima",
                                   lambda i=index: self._move_source(i, -1))
            up.set_sensitive(writable and index > 0)
            down = self._icon_button("go-down-symbolic", "Mover para baixo",
                                     lambda i=index: self._move_source(i, 1))
            down.set_sensitive(writable and index < last)
            remove = self._icon_button("user-trash-symbolic", "Remover fonte de entrada",
                                       lambda i=index: self._remove_source(i))
            remove.set_sensitive(writable and last > 0)
            row.add_suffix(up)
            row.add_suffix(down)
            row.add_suffix(remove)
            group.add(row)
            self._source_rows.append(row)
        add_row = Adw.ActionRow(title="Adicionar fonte de entrada",
                                subtitle="Layouts do teclado disponíveis no sistema")
        add_row.set_sensitive(writable)
        add_action_button(add_row, "Adicionar", self._choose_source)
        group.add(add_row)
        self._source_rows.append(add_row)
        group.set_description("" if writable else "As fontes de entrada estão bloqueadas nesta sessão.")

    def _move_source(self, index, delta):
        if not self.sources.move(index, delta):
            self._notify("Não foi possível reordenar as fontes de entrada.")

    def _remove_source(self, index):
        if not self.sources.remove(index):
            self._notify("Não foi possível remover a fonte de entrada.")

    def _choose_source(self):
        if not self.sources.writable:
            self._notify("As fontes de entrada estão bloqueadas nesta sessão.")
            return
        # A closed dialog cannot be presented again, so each open gets a new one.
        chooser = SourceChooser(self.sources, self._notify)
        chooser.connect("closed", lambda *_args: self._forget_chooser(chooser))
        self._chooser = chooser
        chooser.open(self)

    def _forget_chooser(self, chooser):
        if self._chooser is chooser:
            self._chooser = None

    def _build_repeat(self):
        group = self.group("Repetição de teclas")
        settings = self.keyboard
        gate = lambda: self._enabled(settings, "repeat")  # noqa: E731
        watch = ((settings, "repeat"),)
        rows = (
            self._watch(settings, "repeat", self.setting_switch(
                group, "repeat", "Repetir teclas ao segurar", settings,
                subtitle="Mantém a tecla pressionada para repetir o caractere")),
            self._watch(settings, "delay", self.number(
                group, "delay", "Atraso inicial (ms)", settings,
                lower=100, upper=2000, step=10,
                subtitle="Tempo até a repetição começar"),
                gate=gate, watch=watch),
            self._watch(settings, "repeat-interval", self.number(
                group, "repeat-interval", "Intervalo entre repetições (ms)", settings,
                lower=10, upper=1000, step=5,
                subtitle="Menor intervalo = repetição mais rápida"),
                gate=gate, watch=watch),
        )
        self._describe(group, rows, "Controles de repetição indisponíveis nesta sessão.")

    def _build_cursor(self):
        group = self.group("Cursor de texto")
        settings = self.interface
        gate = lambda: self._enabled(settings, "cursor-blink")  # noqa: E731
        watch = ((settings, "cursor-blink"),)
        rows = (
            self._watch(settings, "cursor-blink", self.setting_switch(
                group, "cursor-blink", "Cursor piscante", settings)),
            self._watch(settings, "cursor-blink-time", self.number(
                group, "cursor-blink-time", "Tempo do pisca (ms)", settings,
                lower=100, upper=2500, step=50),
                gate=gate, watch=watch),
        )
        self._describe(group, rows, "Controles de cursor indisponíveis nesta sessão.")

    def _build_numlock(self):
        group = self.group("NumLock")
        settings = self.keyboard
        rows = (self._watch(settings, "remember-numlock-state", self.setting_switch(
            group, "remember-numlock-state", "Lembrar o estado do NumLock", settings)),)
        self._describe(group, rows)


class PointerPane(_InputPane):
    def __init__(self):
        super().__init__()
        self.mouse = settings_for(MOUSE_SCHEMA)
        self.touchpad = settings_for(TOUCHPAD_SCHEMA)
        self._build_mouse()
        self._build_touchpad()

    @staticmethod
    def _enabled(settings, key):
        return settings.get_boolean(key) if has_key(settings, key) else True

    def _build_mouse(self):
        group = self.group("Mouse")
        settings = self.mouse
        gate = lambda: (  # noqa: E731
            settings.get_int("scroll-wheel-emulation-button") > 0
            if has_key(settings, "scroll-wheel-emulation-button") else True
        )
        rows = (
            self._watch(settings, "speed", self.number(
                group, "speed", "Velocidade do ponteiro", settings,
                lower=-1.0, upper=1.0, step=0.1,
                subtitle="0 mantém o padrão do sistema")),
            self._watch(settings, "accel-profile", self.enum(
                group, "accel-profile", "Perfil de aceleração", settings, ACCEL_LABELS)),
            self._watch(settings, "left-handed", self.setting_boolean(
                group, "left-handed", "Botão primário", settings,
                ((False, "Destro"), (True, "Canhoto")),
                subtitle="Inverte os botões esquerdo e direito")),
            self._watch(settings, "natural-scroll", self.setting_switch(
                group, "natural-scroll", "Rolagem natural", settings,
                subtitle="O conteúdo acompanha o movimento dos dedos")),
            self._watch(settings, "middle-click-emulation", self.setting_switch(
                group, "middle-click-emulation", "Emular clique do meio", settings,
                subtitle="Clique esquerdo e direito juntos")),
            self._watch(settings, "double-click", self.number(
                group, "double-click", "Tempo do clique duplo (ms)", settings,
                lower=100, upper=1000, step=50)),
            self._watch(settings, "scroll-wheel-emulation-button", self.number(
                group, "scroll-wheel-emulation-button", "Rolar com o botão", settings,
                lower=0, upper=24, step=1, subtitle="0 desativa a rolagem por botão")),
            self._watch(settings, "scroll-wheel-emulation-button-lock", self.setting_switch(
                group, "scroll-wheel-emulation-button-lock", "Travar o botão de rolagem", settings),
                gate=gate, watch=((settings, "scroll-wheel-emulation-button"),)),
        )
        self._describe(group, rows, "Controles de mouse indisponíveis nesta sessão.")
        for key in ("speed", "accel-profile", "left-handed", "natural-scroll",
                    "middle-click-emulation", "double-click",
                    "scroll-wheel-emulation-button", "scroll-wheel-emulation-button-lock"):
            self._rekey(key, f"mouse:{key}")

    def _build_touchpad(self):
        group = self.group("Touchpad")
        settings = self.touchpad
        tapping = lambda: self._enabled(settings, "tap-to-click")  # noqa: E731
        dragging = lambda: tapping() and self._enabled(settings, "tap-and-drag")  # noqa: E731
        typing = lambda: self._enabled(settings, "disable-while-typing")  # noqa: E731
        rows = (
            self._watch(settings, "send-events", self.enum(
                group, "send-events", "Touchpad", settings, SEND_EVENTS_LABELS)),
            self._watch(settings, "speed", self.number(
                group, "speed", "Velocidade do ponteiro", settings,
                lower=-1.0, upper=1.0, step=0.1,
                subtitle="0 mantém o padrão do sistema")),
            self._watch(settings, "accel-profile", self.enum(
                group, "accel-profile", "Perfil de aceleração", settings, ACCEL_LABELS)),
            self._watch(settings, "natural-scroll", self.setting_switch(
                group, "natural-scroll", "Rolagem natural", settings,
                subtitle="O conteúdo acompanha o movimento dos dedos")),
            self._watch(settings, "left-handed", self.enum(
                group, "left-handed", "Botão primário", settings, HANDEDNESS_LABELS)),
            self._watch(settings, "tap-to-click", self.setting_switch(
                group, "tap-to-click", "Toque para clicar", settings)),
            self._watch(settings, "tap-button-map", self.enum(
                group, "tap-button-map", "Mapa de toques", settings, TAP_MAP_LABELS),
                gate=tapping, watch=((settings, "tap-to-click"),)),
            self._watch(settings, "tap-and-drag", self.setting_switch(
                group, "tap-and-drag", "Toque e arraste", settings),
                gate=tapping, watch=((settings, "tap-to-click"),)),
            self._watch(settings, "tap-and-drag-lock", self.setting_switch(
                group, "tap-and-drag-lock", "Travar toque e arraste", settings),
                gate=dragging, watch=((settings, "tap-to-click"), (settings, "tap-and-drag"))),
            self._watch(settings, "two-finger-scrolling-enabled", self.setting_switch(
                group, "two-finger-scrolling-enabled", "Rolagem com dois dedos", settings)),
            self._watch(settings, "edge-scrolling-enabled", self.setting_switch(
                group, "edge-scrolling-enabled", "Rolagem na borda", settings)),
            self._watch(settings, "scroll-speed", self.number(
                group, "scroll-speed", "Velocidade da rolagem", settings,
                lower=0.1, upper=10.0, step=0.1, subtitle="1.0 mantém o padrão")),
            self._watch(settings, "click-method", self.enum(
                group, "click-method", "Método de clique", settings, CLICK_METHOD_LABELS)),
            self._watch(settings, "disable-while-typing", self.setting_switch(
                group, "disable-while-typing", "Desativar ao digitar", settings)),
            self._watch(settings, "disable-while-typing-timeout", self.number(
                group, "disable-while-typing-timeout", "Tempo até reativar (ms)", settings,
                lower=100, upper=5000, step=50),
                gate=typing, watch=((settings, "disable-while-typing"),)),
            self._watch(settings, "middle-click-emulation", self.setting_switch(
                group, "middle-click-emulation", "Emular clique do meio", settings,
                subtitle="Clique esquerdo e direito juntos")),
        )
        self._describe(group, rows, "Controles de touchpad indisponíveis nesta sessão.")
        for key in ("send-events", "speed", "accel-profile", "natural-scroll", "left-handed",
                    "tap-to-click", "tap-button-map", "tap-and-drag", "tap-and-drag-lock",
                    "two-finger-scrolling-enabled", "edge-scrolling-enabled", "scroll-speed",
                    "click-method", "disable-while-typing", "disable-while-typing-timeout",
                    "middle-click-emulation"):
            self._rekey(key, f"touchpad:{key}")
