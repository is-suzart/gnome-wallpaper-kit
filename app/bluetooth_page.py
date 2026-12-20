"""Bluetooth adapters and paired devices backed by BlueZ."""

from gi.repository import Adw, Gio, GLib, Gtk

from bocchi_grouped_list import list_icon
from bocchi_settings import SettingsPane, add_action_button

ADAPTER = "org.bluez.Adapter1"
DEVICE = "org.bluez.Device1"


def property_value(proxy, key, fallback=None):
    value = proxy.get_cached_property(key)
    return value.unpack() if value is not None else fallback


class BluetoothPane(SettingsPane):
    def __init__(self, notify):
        super().__init__()
        self._notify = notify
        self._manager = None
        self._loading = False
        self._syncing = False
        self._pending = set()
        self._refresh_source = 0
        self._adapters = {}
        self._devices = {}
        self._radios = self.remember("bluetooth-enabled", self.group("Adaptadores Bluetooth", "Lendo adaptadores…"))
        self._paired = self.remember("bluetooth-paired", self.group("Dispositivos pareados"))
        self._paired.set_visible(False)
        self.connect("map", self._load)

    def _load(self, *_args):
        if self._manager:
            self._queue_refresh()
        elif not self._loading:
            self._loading = True
            Gio.DBusObjectManagerClient.new_for_bus(
                Gio.BusType.SYSTEM, Gio.DBusObjectManagerClientFlags.DO_NOT_AUTO_START,
                "org.bluez", "/", None, None, None, self._ready,
            )

    def _ready(self, _source, result):
        self._loading = False
        try:
            self._manager = Gio.DBusObjectManagerClient.new_for_bus_finish(result)
        except GLib.Error:
            self._radios.set_description("Não foi possível consultar o serviço Bluetooth.")
            return
        for signal in ("object-added", "object-removed", "interface-added", "interface-removed",
                       "interface-proxy-properties-changed", "notify::name-owner"):
            self._manager.connect(signal, self._queue_refresh)
        self._queue_refresh()

    def _queue_refresh(self, *_args):
        if not self._refresh_source:
            self._refresh_source = GLib.idle_add(self._refresh)

    def _refresh(self):
        self._refresh_source = 0
        adapters = {}
        devices = {}
        for obj in self._manager.get_objects():
            path = obj.get_object_path()
            adapter = obj.get_interface(ADAPTER)
            if adapter is not None:
                adapters[path] = adapter
            device = obj.get_interface(DEVICE)
            if device is not None and (property_value(device, "Paired") or property_value(device, "Bonded")):
                devices[path] = device

        for path in self._adapters.keys() - adapters.keys():
            self._radios.remove(self._adapters.pop(path))
        for path in self._devices.keys() - devices.keys():
            row, _ = self._devices.pop(path)
            self._paired.remove(row)

        self._syncing = True
        try:
            for path, proxy in adapters.items():
                if path not in self._adapters:
                    row = Adw.SwitchRow()
                    row.add_prefix(list_icon("bluetooth-symbolic"))
                    row.connect("notify::active", self._change_power, path)
                    self._radios.add(row)
                    self._adapters[path] = row
                row = self._adapters[path]
                alias = property_value(proxy, "Alias", "Adaptador Bluetooth")
                row.set_title(GLib.markup_escape_text(alias))
                row.set_active(bool(property_value(proxy, "Powered")))
                row.set_sensitive(path not in self._pending)
            for path, proxy in devices.items():
                self._update_device(path, proxy, adapters)
        finally:
            self._syncing = False

        if not self._manager.get_name_owner():
            status = "O serviço Bluetooth está indisponível."
        elif not adapters:
            status = "Nenhum adaptador Bluetooth encontrado."
        else:
            status = ""
        self._radios.set_description(status)
        self._paired.set_visible(bool(adapters))
        self._paired.set_description("" if devices else "Nenhum dispositivo pareado.")
        return GLib.SOURCE_REMOVE

    def _update_device(self, path, proxy, adapters):
        if path not in self._devices:
            row = Adw.ActionRow()
            theme = Gtk.IconTheme.get_for_display(row.get_display())
            icon_name = f"{property_value(proxy, 'Icon', '')}-symbolic"
            row.add_prefix(list_icon(icon_name if theme.has_icon(icon_name) else "bluetooth-symbolic"))
            button = add_action_button(row, "Conectar", lambda: self._connect_device(path))
            self._paired.add(row)
            self._devices[path] = row, button
        row, button = self._devices[path]
        alias = property_value(proxy, "Alias") or property_value(proxy, "Name", "Dispositivo Bluetooth")
        connected = property_value(proxy, "Connected", False)
        adapter = adapters.get(property_value(proxy, "Adapter"))
        powered = adapter is not None and property_value(adapter, "Powered", False)
        row.set_title(GLib.markup_escape_text(alias))
        row.set_subtitle("Conectado" if connected else ("Pareado" if powered else "Adaptador desligado"))
        if connected:
            row.add_css_class("bocchi-preference-highlight")
        else:
            row.remove_css_class("bocchi-preference-highlight")
        button.set_label("Desconectar" if connected else "Conectar")
        button.set_sensitive(powered and path not in self._pending)

    def _change_power(self, row, _property, path):
        if self._syncing or path in self._pending:
            return
        proxy = self._manager.get_interface(path, ADAPTER)
        if proxy is None:
            self._queue_refresh()
            return
        value = GLib.Variant("b", row.get_active())
        self._pending.add(path)
        row.set_sensitive(False)
        self._call(proxy, "org.freedesktop.DBus.Properties.Set",
                   GLib.Variant("(ssv)", (ADAPTER, "Powered", value)), 6000,
                   "Não foi possível alterar o adaptador Bluetooth.")

    def _connect_device(self, path):
        proxy = self._manager.get_interface(path, DEVICE)
        if proxy is None or path in self._pending:
            return
        disconnect = property_value(proxy, "Connected", False)
        self._pending.add(path)
        self._devices[path][1].set_sensitive(False)
        self._call(proxy, "Disconnect" if disconnect else "Connect", None, 30000,
                   "Não foi possível desconectar." if disconnect else "Não foi possível conectar.")

    def _call(self, proxy, method, params, timeout, error):
        path = proxy.get_object_path()

        def done(source, result):
            self._pending.discard(path)
            try:
                source.call_finish(result)
            except GLib.Error:
                self._notify(error)
            self._queue_refresh()

        proxy.call(method, params, Gio.DBusCallFlags.NONE, timeout, None, done)
