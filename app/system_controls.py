"""Native display and power controls backed by GNOME and UPower."""

from gi.repository import Adw, Gio, GLib, Gtk


from bocchi_settings import SettingsPane, has_key, settings_for


class DisplayPane(SettingsPane):
    SERVICE = "org.gnome.Mutter.DisplayConfig"
    PATH = "/org/gnome/Mutter/DisplayConfig"

    def __init__(self):
        super().__init__()
        self.monitor_group = self.group("Monitores")
        self.monitor_rows = []
        self._proxy = None
        self._connecting = False
        self._serial = 0
        self._show_monitor_rows([("Lendo monitores…", "")])
        self.controls["displays"] = self.monitor_group
        self.connect("map", self._connect_mutter)

        self.color = settings_for("org.gnome.settings-daemon.plugins.color")
        light = self.group("Luz noturna")
        if self.setting_switch(light, "night-light-enabled", "Ativar Luz noturna", self.color) is None:
            light.set_description("Luz noturna indisponível nesta sessão.")
            return
        enabled_key = "night-light-enabled"
        automatic_key = "night-light-schedule-automatic"
        automatic = self.setting_switch(light, automatic_key, "Usar nascer e pôr do sol", self.color)
        if automatic is not None:
            for key, title in (("night-light-schedule-from", "Começar às"),
                               ("night-light-schedule-to", "Encerrar às")):
                if has_key(self.color, key):
                    row = self._clock_row(light, key, title)

                    def sync_schedule(*_args, widget=row, time_key=key):
                        widget.set_visible(not self.color.get_boolean(automatic_key))
                        widget.set_sensitive(self.color.get_boolean(enabled_key) and self.color.is_writable(time_key))

                    for signal in (f"changed::{automatic_key}", f"changed::{enabled_key}",
                                   f"writable-changed::{key}"):
                        self.color.connect(signal, sync_schedule)
                    sync_schedule()
        if has_key(self.color, "night-light-temperature"):
            self._temperature(light)

    def _clock_row(self, group, key, title):
        row = self.remember(key, Adw.EntryRow(title=title))
        group.add(row)

        def reload_value(*_args):
            minutes = round(self.color.get_double(key) * 60) % 1440
            row.set_text(f"{minutes // 60:02d}:{minutes % 60:02d}")

        def apply(*_args):
            try:
                hour, minute = map(int, row.get_text().split(":"))
                if not (0 <= hour < 24 and 0 <= minute < 60):
                    raise ValueError
            except ValueError:
                reload_value()
                return
            if self.color.is_writable(key):
                self.color.set_double(key, hour + minute / 60)
            reload_value()

        row.connect("entry-activated", apply)
        focus = Gtk.EventControllerFocus()
        focus.connect("leave", apply)
        row.add_controller(focus)
        self.color.connect(f"changed::{key}", reload_value)
        reload_value()
        return row

    def _temperature(self, group):
        key = "night-light-temperature"
        schema_key = self.color.props.settings_schema.get_key(key)
        kind, limits = schema_key.get_range().unpack()
        low, high = limits if kind == "range" else (1000, 10000)
        row = self.remember(key, Adw.SpinRow(
            title="Temperatura da cor (K)",
            adjustment=Gtk.Adjustment(lower=low, upper=high, step_increment=100, page_increment=500),
        ))
        group.add(row)
        syncing = False

        def sync(*_args):
            nonlocal syncing
            syncing = True
            try:
                value = self.color.get_uint(key)
                row.get_adjustment().set_lower(min(low, value))
                row.get_adjustment().set_upper(max(high, value))
                row.set_value(value)
                row.set_sensitive(self.color.get_boolean("night-light-enabled") and self.color.is_writable(key))
            finally:
                syncing = False

        def change(*_args):
            value = round(row.get_value())
            if not syncing and self.color.is_writable(key) and value != self.color.get_uint(key):
                self.color.set_uint(key, value)

        for signal in (f"changed::{key}", "changed::night-light-enabled", f"writable-changed::{key}"):
            self.color.connect(signal, sync)
        row.connect("notify::value", change)
        sync()

    def _connect_mutter(self, *_):
        if self._proxy is not None:
            self._refresh_monitors()
        elif not self._connecting:
            self._connecting = True
            Gio.DBusProxy.new_for_bus(
                Gio.BusType.SESSION, Gio.DBusProxyFlags.DO_NOT_LOAD_PROPERTIES | Gio.DBusProxyFlags.DO_NOT_AUTO_START,
                None, self.SERVICE, self.PATH, self.SERVICE, None, self._mutter_ready,
            )

    def _mutter_ready(self, _source, result):
        self._connecting = False
        try:
            self._proxy = Gio.DBusProxy.new_for_bus_finish(result)
        except GLib.Error:
            self._show_monitor_rows([("Monitores indisponíveis", "O serviço de tela do GNOME não respondeu.")])
            return
        self._proxy.connect("g-signal", self._monitor_signal)
        self._proxy.connect("notify::g-name-owner", lambda *_: self._refresh_monitors())
        self._refresh_monitors()

    def _monitor_signal(self, _proxy, _sender, signal, _params):
        if signal == "MonitorsChanged":
            self._refresh_monitors()

    def _refresh_monitors(self):
        self._serial += 1
        self._proxy.call("GetCurrentState", None, Gio.DBusCallFlags.NONE, 2500,
                         None, self._monitors_loaded, self._serial)

    def _monitors_loaded(self, proxy, result, serial):
        try:
            _, monitors, logical, _ = proxy.call_finish(result).unpack()
        except GLib.Error:
            if serial == self._serial:
                self._show_monitor_rows([("Monitores indisponíveis", "O serviço de tela do GNOME não respondeu.")])
            return
        if serial != self._serial:
            return
        locations = {tuple(spec): (scale, primary)
                     for _, _, scale, _transform, primary, specs, _props in logical for spec in specs}
        rows = []
        for spec, modes, props in monitors:
            name = props.get("display-name") or spec[2] or spec[0]
            mode = next((mode for mode in modes if mode[-1].get("is-current")), None)
            scale, primary = locations.get(tuple(spec), (None, False))
            detail = f"{mode[1]} × {mode[2]} · {mode[3]:.0f} Hz" if mode else "Desativado"
            if scale is not None:
                detail += f" · {scale:.0%}"
            if primary:
                detail += " · Principal"
            rows.append((name, detail))
        self._show_monitor_rows(rows or [("Nenhum monitor detectado", "")])

    def _show_monitor_rows(self, rows):
        for row in self.monitor_rows:
            self.monitor_group.remove(row)
        self.monitor_rows = []
        for title, detail in rows:
            row = Adw.ActionRow(title=GLib.markup_escape_text(title), subtitle=GLib.markup_escape_text(detail))
            self.monitor_group.add(row)
            self.monitor_rows.append(row)


class PowerPane(SettingsPane):
    SERVICES = (
        ("org.freedesktop.UPower.PowerProfiles", "/org/freedesktop/UPower/PowerProfiles"),
        ("net.hadess.PowerProfiles", "/net/hadess/PowerProfiles"),
    )
    PROFILES = {"power-saver": "Economia de energia", "balanced": "Equilibrado", "performance": "Desempenho"}
    TIMEOUTS = (300, 600, 900, 1200, 1800, 2700, 3600, 7200)

    def __init__(self, notify):
        super().__init__()
        self._notify = notify
        self._proxy = None
        self._connecting = False
        self._changing = False
        self._syncing = False
        self._profiles = []

        group = self.group("Energia")
        self.profile = self.remember("power-profile", Adw.ComboRow(title="Perfil de energia"))
        self.profile.set_sensitive(False)
        self.profile.connect("notify::selected", self._profile_selected)
        group.add(self.profile)
        self.connect("map", self._start_profiles)

        self.power = settings_for("org.gnome.settings-daemon.plugins.power")
        sleep = self.group("Economia e suspensão")
        if self.power is None:
            sleep.set_description("Configurações de suspensão indisponíveis nesta sessão.")
            return
        self.setting_switch(sleep, "idle-dim", "Escurecer a tela quando ociosa", self.power)
        self.setting_switch(sleep, "power-saver-profile-on-low-battery",
                            "Economizar energia com bateria fraca", self.power)
        for supply, title in (("ac", "Suspender na tomada"), ("battery", "Suspender na bateria")):
            self._sleep_control(sleep, supply, title)

    def _start_profiles(self, *_):
        if self._proxy:
            self._sync_profiles()
        elif not self._connecting:
            self._connect_profiles(0)

    def _connect_profiles(self, index):
        self._connecting = True
        self.profile.set_subtitle("Lendo perfis…")
        service, path = self.SERVICES[index]
        Gio.DBusProxy.new_for_bus(Gio.BusType.SYSTEM, Gio.DBusProxyFlags.NONE, None, service,
                                 path, service, None, self._profile_ready, index)

    def _profile_ready(self, _source, result, index):
        try:
            proxy = Gio.DBusProxy.new_for_bus_finish(result)
        except GLib.Error:
            proxy = None
        if (proxy is None or proxy.get_cached_property("Profiles") is None) and index + 1 < len(self.SERVICES):
            self._connect_profiles(index + 1)
            return
        self._connecting = False
        self._proxy = proxy
        if proxy is not None:
            for signal in ("g-properties-changed", "notify::g-name-owner"):
                proxy.connect(signal, self._sync_profiles)
        self._sync_profiles()

    def _sync_profiles(self, *_):
        profiles = self._proxy.get_cached_property("Profiles") if self._proxy else None
        active = self._proxy.get_cached_property("ActiveProfile") if self._proxy else None
        ids = [entry["Profile"] for entry in profiles.unpack() if "Profile" in entry] if profiles else []
        self._syncing = True
        try:
            if ids != self._profiles:
                self._profiles = ids
                self.profile.set_model(Gtk.StringList.new([self.PROFILES.get(p, p) for p in ids]))
            current = active.unpack() if active else None
            self.profile.set_selected(ids.index(current) if current in ids else Gtk.INVALID_LIST_POSITION)
            self.profile.set_sensitive(bool(ids) and not self._changing)
            self.profile.set_subtitle("" if ids else "Serviço de perfis de energia indisponível.")
        finally:
            self._syncing = False

    def _profile_selected(self, row, *_):
        index = row.get_selected()
        if self._syncing or self._changing or not self._proxy or index >= len(self._profiles):
            return
        target = self._profiles[index]
        current = self._proxy.get_cached_property("ActiveProfile")
        if current and current.unpack() == target:
            return
        self._changing = True
        row.set_sensitive(False)
        self._proxy.call("org.freedesktop.DBus.Properties.Set",
                         GLib.Variant("(ssv)", (self._proxy.get_interface_name(), "ActiveProfile",
                                                 GLib.Variant("s", target))),
                         Gio.DBusCallFlags.ALLOW_INTERACTIVE_AUTHORIZATION, 10000, None, self._profile_written)

    def _profile_written(self, proxy, result):
        self._changing = False
        try:
            proxy.call_finish(result)
        except GLib.Error:
            self._notify("Não foi possível alterar o perfil de energia.")
        self._sync_profiles()

    def _sleep_control(self, group, supply, title):
        timeout_key = f"sleep-inactive-{supply}-timeout"
        action_key = f"sleep-inactive-{supply}-type"
        if not all(has_key(self.power, key) for key in (timeout_key, action_key)):
            return
        row = self.remember(timeout_key, Adw.ComboRow(title=title))
        group.add(row)
        choices = []
        syncing = False

        def refresh(*_args):
            nonlocal syncing
            syncing = True
            try:
                timeout = self.power.get_int(timeout_key)
                action = self.power.get_string(action_key)
                options = [(0, "Nunca")]
                options.extend((time, f"{time // 60} min") for time in sorted(set(self.TIMEOUTS) | {timeout}) if time > 0)
                if action not in ("nothing", "suspend"):
                    options.insert(0, (-1, "Outra ação configurada"))
                    selected = -1
                else:
                    selected = timeout if action == "suspend" and timeout > 0 else 0
                values = [value for value, _ in options]
                if values != choices:
                    choices[:] = values
                    row.set_model(Gtk.StringList.new([label for _, label in options]))
                row.set_selected(choices.index(selected))
                row.set_sensitive(all(self.power.is_writable(key) for key in (timeout_key, action_key)))
            finally:
                syncing = False

        def choose(*_args):
            index = row.get_selected()
            if syncing or index >= len(choices) or choices[index] < 0:
                return
            timeout = choices[index]
            action = "suspend" if timeout else "nothing"
            if self.power.get_string(action_key) == action and (
                not timeout or self.power.get_int(timeout_key) == timeout
            ):
                return
            # Commit the action and timeout together without putting other bound rows in delay mode.
            update = settings_for(self.power.props.settings_schema.get_id())
            update.delay()
            if (not timeout or update.set_int(timeout_key, timeout)) and update.set_string(action_key, action):
                update.apply()
            else:
                update.revert()
                refresh()
                self._notify("Não foi possível alterar a suspensão automática.")

        for key in (timeout_key, action_key):
            self.power.connect(f"changed::{key}", refresh)
            self.power.connect(f"writable-changed::{key}", refresh)
        row.connect("notify::selected", choose)
        refresh()
