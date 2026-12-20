"""Native keyboard and mouse/touchpad controls backed by GSettings.

Covers the common gnome-control-center actions for "Teclado" and
"Mouse/Touchpad". Input sources and shortcut mappings are intentionally left to
the GNOME Settings advanced link owned by system_page.
"""

from bocchi_settings import SettingsPane, has_key, settings_for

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
    def _describe(group, rows, text=UNAVAILABLE):
        if not any(row is not None for row in rows):
            group.set_description(text)

    def _rekey(self, old_key, new_key):
        row = self.controls.pop(old_key, None)
        if row is not None:
            self.controls[new_key] = row
        return row


class KeyboardPane(_InputPane):
    def __init__(self):
        super().__init__()
        self.keyboard = settings_for(KEYBOARD_SCHEMA)
        self.interface = settings_for(INTERFACE_SCHEMA)
        self._build_repeat()
        self._build_cursor()
        self._build_numlock()

    def _enabled(self, settings, key):
        return settings.get_boolean(key) if has_key(settings, key) else True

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
