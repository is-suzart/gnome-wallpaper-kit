"""Wi-Fi controls for the NetworkManager session using its introspected client."""

import gi
from gi.repository import Adw, GLib

from bocchi_grouped_list import list_icon
from bocchi_settings import SettingsPane, add_action_button

try:
    gi.require_version("NM", "1.0")
    from gi.repository import NM
except (ImportError, ValueError):
    NM = None


def ssid_label(ap):
    ssid = ap.get_ssid()
    return bytes(ssid.get_data()).decode("utf-8", errors="replace") if ssid else ""


class WifiPane(SettingsPane):
    def __init__(self, notify):
        super().__init__()
        self._notify = notify
        self._client = None
        self._loading = False
        self._syncing = False
        self._radio_pending = False
        self._connection_pending = False
        self._scans_pending = 0
        self._device_signals = {}
        self._source = 0
        self._profiles = {}
        self._saved_rows = {}
        self._nearby_rows = {}
        group = self.group("Wi-Fi")
        self.radio = self.remember("wifi-enabled", Adw.SwitchRow(title="Ativar Wi-Fi", sensitive=False))
        self.radio.add_prefix(list_icon("network-wireless-symbolic"))
        self.radio.connect("notify::active", self._change_radio)
        group.add(self.radio)
        scan = self.remember("wifi-scan", Adw.ActionRow(title="Buscar redes"))
        scan.add_prefix(list_icon("view-refresh-symbolic"))
        self._scan_button = add_action_button(scan, "Buscar", self._scan)
        scan.set_activatable_widget(self._scan_button)
        group.add(scan)
        self._scan_button.set_sensitive(False)
        self._saved = self.remember("wifi-saved", self.group("Redes salvas"))
        self._nearby = self.remember("wifi-nearby", self.group("Redes próximas"))
        self._saved.set_visible(False)
        self._nearby.set_visible(False)
        self.radio.set_subtitle("Lendo conexão…" if NM else "O cliente do NetworkManager está indisponível.")
        self.connect("map", self._load)

    def _load(self, *_args):
        if self._client is not None:
            self._queue_refresh()
        elif NM is not None and not self._loading:
            self._loading = True
            NM.Client.new_async(None, self._ready)

    def _ready(self, _source, result):
        self._loading = False
        try:
            self._client = NM.Client.new_finish(result)
        except GLib.Error:
            self.radio.set_subtitle("Não foi possível conectar ao NetworkManager.")
            return
        for signal in ("notify::nm-running", "notify::wireless-enabled", "notify::wireless-hardware-enabled",
                       "notify::active-connections", "device-added", "device-removed",
                       "connection-added", "connection-removed", "permission-changed"):
            self._client.connect(signal, self._queue_refresh)
        self._queue_refresh()

    def _devices(self):
        return [device for device in self._client.get_devices() if isinstance(device, NM.DeviceWifi)]

    def _queue_refresh(self, *_args):
        if not self._source:
            self._source = GLib.idle_add(self._refresh)

    def _refresh(self):
        self._source = 0
        devices = self._devices()
        for device in self._device_signals.keys() - set(devices):
            for handler in self._device_signals.pop(device):
                device.disconnect(handler)
        for device in devices:
            if device not in self._device_signals:
                self._device_signals[device] = [
                    device.connect(signal, self._queue_refresh)
                    for signal in ("access-point-added", "access-point-removed", "notify::active-connection",
                                   "notify::available-connections", "notify::state", "notify::last-scan")
                ]

        enabled = self._client.wireless_get_enabled()
        hardware = self._client.wireless_hardware_get_enabled()
        available = self._client.get_nm_running() and bool(devices)
        allowed = self._client.get_permission_result(NM.ClientPermission.ENABLE_DISABLE_WIFI)
        self._syncing = True
        self.radio.set_active(enabled)
        self.radio.set_sensitive(available and hardware and allowed != NM.ClientPermissionResult.NO
                                 and not self._radio_pending)
        self._syncing = False
        if not self._client.get_nm_running():
            status = "O serviço NetworkManager está indisponível."
        elif not devices:
            status = "Nenhum adaptador Wi-Fi encontrado."
        elif not hardware:
            status = "O Wi-Fi está bloqueado pelo hardware ou pelo modo avião."
        else:
            status = ""
        self.radio.set_subtitle(status)
        usable = available and enabled and hardware
        self._scan_button.set_sensitive(usable and not self._scans_pending)
        self._saved.set_visible(usable)
        self._nearby.set_visible(usable)
        if usable:
            self._refresh_networks(devices)
        return GLib.SOURCE_REMOVE

    def _refresh_networks(self, devices):
        profiles = {}
        nearby = {}
        for device in devices:
            access_points = device.get_access_points()
            active = device.get_active_connection()
            for profile in device.get_available_connections():
                uuid = profile.get_uuid()
                connected = active is not None and active.get_uuid() == uuid
                matching = [ap for ap in access_points if ap.connection_valid(profile)]
                best = max(matching, key=lambda ap: ap.get_strength(), default=None)
                strength = best.get_strength() if best else -1
                rating = (connected, strength)
                if uuid not in profiles or rating > profiles[uuid][0]:
                    profiles[uuid] = (rating, profile, device, best, active if connected else None)
            for ap in access_points:
                label = ssid_label(ap)
                if label:
                    nearby[label] = max(ap.get_strength(), nearby.get(label, 0))

        for uuid in self._saved_rows.keys() - profiles.keys():
            row, _ = self._saved_rows.pop(uuid)
            self._saved.remove(row)
        for uuid, (rating, profile, device, ap, active) in sorted(
            profiles.items(), key=lambda item: (not item[1][0][0], item[1][1].get_id().casefold())
        ):
            if uuid not in self._saved_rows:
                row = Adw.ActionRow(title=GLib.markup_escape_text(profile.get_id()))
                row.add_prefix(list_icon("network-wireless-symbolic"))
                button = add_action_button(row, "Conectar", lambda key=uuid: self._connect_profile(key))
                self._saved.add(row)
                self._saved_rows[uuid] = row, button
            row, button = self._saved_rows[uuid]
            status = "Em uso" if active else (f"Sinal {rating[1]}%" if ap else "Perfil salvo")
            row.set_subtitle(status)
            button.set_label("Desconectar" if active else "Conectar")
            button.set_sensitive(not self._connection_pending)
        self._profiles = profiles
        self._saved.set_description("" if profiles else "Nenhuma rede salva disponível.")

        for label in self._nearby_rows.keys() - nearby.keys():
            self._nearby.remove(self._nearby_rows.pop(label))
        for label, strength in sorted(nearby.items(), key=lambda item: (-item[1], item[0].casefold())):
            if label not in self._nearby_rows:
                row = Adw.ActionRow(title=GLib.markup_escape_text(label))
                row.add_prefix(list_icon("network-wireless-symbolic"))
                self._nearby.add(row)
                self._nearby_rows[label] = row
            self._nearby_rows[label].set_subtitle(f"Sinal {strength}%")
        self._nearby.set_description("" if nearby else "Use Buscar redes para atualizar a lista.")

    def _change_radio(self, row, *_args):
        if self._syncing or self._radio_pending or self._client is None:
            return
        self._radio_pending = True
        row.set_sensitive(False)
        self._client.dbus_set_property(
            "/org/freedesktop/NetworkManager", "org.freedesktop.NetworkManager", "WirelessEnabled",
            GLib.Variant("b", row.get_active()), 6000, None, self._radio_done,
        )

    def _radio_done(self, client, result):
        self._radio_pending = False
        try:
            client.dbus_set_property_finish(result)
        except GLib.Error:
            self._notify("Não foi possível alterar o Wi-Fi.")
        self._queue_refresh()

    def _scan(self):
        devices = self._devices()
        self._scans_pending = len(devices)
        self._scan_button.set_sensitive(False)
        for device in devices:
            device.request_scan_async(None, self._scan_done)

    def _scan_done(self, device, result):
        self._scans_pending -= 1
        try:
            device.request_scan_finish(result)
        except GLib.Error:
            self._notify("Não foi possível buscar redes neste adaptador.")
        self._queue_refresh()

    def _connect_profile(self, uuid):
        if self._connection_pending or uuid not in self._profiles:
            return
        _, profile, device, ap, active = self._profiles[uuid]
        self._connection_pending = True
        self._queue_refresh()
        if active is not None:
            self._client.deactivate_connection_async(active, None, self._connection_done, False)
        else:
            self._client.activate_connection_async(profile, device, ap.get_path() if ap else None,
                                                   None, self._connection_done, True)

    def _connection_done(self, client, result, connecting):
        self._connection_pending = False
        try:
            if connecting:
                client.activate_connection_finish(result)
            else:
                client.deactivate_connection_finish(result)
        except GLib.Error:
            self._notify("Não foi possível conectar." if connecting else "Não foi possível desconectar.")
        self._queue_refresh()
