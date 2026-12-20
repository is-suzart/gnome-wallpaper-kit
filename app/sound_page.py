"""Input and output controls for the session's PulseAudio-compatible server."""

import json
import shutil

from gi.repository import Adw, Gio, GLib, Gtk

from bocchi_settings import SettingsPane, has_key, settings_for

VOLUME_NORMAL = 65536


def devices_from_list(items, kind):
    devices = {}
    for item in items:
        name = item["name"]
        monitor = item.get("monitor_of_sink") not in (None, "", "n/a", -1, 4294967295)
        if kind == "source" and (name.endswith(".monitor") or monitor):
            continue
        devices[name] = item
    return devices


def channel_values(device):
    return [channel["value"] for channel in device.get("volume", {}).values()
            if isinstance(channel.get("value"), int) and channel["value"] >= 0]


def scaled_volume(channels, percentage):
    target = round(percentage * VOLUME_NORMAL / 100)
    peak = max(channels, default=0)
    if not peak:
        return [str(target)]
    return [str(round(channel * target / peak)) for channel in channels]


class SoundPane(SettingsPane):
    def __init__(self, notify):
        super().__init__()
        self._notify = notify
        self._binary = shutil.which("pactl")
        self._subscriber = None
        self._stream = None
        self._refresh_source = 0
        self._reading = False
        self._refresh_again = False
        self._syncing = False
        self._changing = set()
        self._volume_timers = {}
        self._entries = {}

        for kind, title in (("sink", "Saída"), ("source", "Entrada")):
            self._build_endpoint(kind, title)
        group = self.group("Volume")
        self._sound_settings = settings_for("org.gnome.desktop.sound")
        boost = self.setting_switch(group, "allow-volume-above-100-percent",
                                    "Permitir volume acima de 100%", self._sound_settings)
        if boost is not None:
            self._sound_settings.connect("changed::allow-volume-above-100-percent",
                                         lambda *_: self._refresh())
        self._message = Gtk.Label(xalign=0, wrap=True)
        self._message.add_css_class("bocchi-sub")
        self.append(self._message)
        self._show_unavailable("Lendo dispositivos de áudio…" if self._binary else "Controle de áudio indisponível. Instale o utilitário pactl.")
        self.connect("map", self._start)
        self.connect("unmap", self._stop)

    def _build_endpoint(self, kind, title):
        group = self.group(title)
        device = self.remember(f"{kind}-device", Adw.ComboRow(title="Dispositivo"))
        device.connect("notify::selected", self._select_device, kind)
        group.add(device)
        volume = self.remember(f"{kind}-volume", Adw.SpinRow(
            title="Volume (%)",
            adjustment=Gtk.Adjustment(lower=0, upper=100, step_increment=1, page_increment=10),
        ))
        volume.connect("notify::value", self._volume_changed, kind)
        group.add(volume)
        mute = self.remember(f"{kind}-mute", Adw.SwitchRow(title="Silenciar"))
        mute.connect("notify::active", self._mute_changed, kind)
        group.add(mute)
        self._entries[kind] = {
            "device": device, "volume": volume, "mute": mute, "items": {}, "names": [], "selected": None,
        }

    def _show_unavailable(self, text):
        self._message.set_label(text)
        self._message.set_visible(True)
        for entry in self._entries.values():
            for key in ("device", "volume", "mute"):
                entry[key].set_sensitive(False)

    def _start(self, *_):
        if not self._binary:
            return
        self._refresh()
        if self._subscriber is not None:
            return
        try:
            self._subscriber = Gio.Subprocess.new(
                [self._binary, "subscribe"], Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE,
            )
            self._stream = Gio.DataInputStream.new(self._subscriber.get_stdout_pipe())
            self._stream.read_line_async(GLib.PRIORITY_DEFAULT, None, self._on_audio_event)
        except GLib.Error:
            self._subscriber = self._stream = None

    def _stop(self, *_):
        if self._refresh_source:
            GLib.source_remove(self._refresh_source)
            self._refresh_source = 0
        if self._subscriber is not None:
            self._subscriber.force_exit()
            self._subscriber = self._stream = None

    def _on_audio_event(self, stream, result):
        try:
            line, _ = stream.read_line_finish(result)
        except GLib.Error:
            line = None
        if stream is not self._stream:
            return
        if line is None:
            self._subscriber = self._stream = None
            self._schedule_refresh()
            return
        if any(item in bytes(line) for item in (b" on sink ", b" on source ", b" on server ", b" on card ")):
            self._schedule_refresh()
        stream.read_line_async(GLib.PRIORITY_DEFAULT, None, self._on_audio_event)

    def _schedule_refresh(self):
        if self.get_mapped() and not self._refresh_source:
            self._refresh_source = GLib.timeout_add(90, self._scheduled_refresh)

    def _scheduled_refresh(self):
        self._refresh_source = 0
        self._refresh()
        return GLib.SOURCE_REMOVE

    def _run(self, argv, callback):
        try:
            process = Gio.Subprocess.new(
                [self._binary, *argv], Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE,
            )
        except GLib.Error:
            callback(None)
            return

        def finish(proc, result):
            try:
                _, output, _ = proc.communicate_utf8_finish(result)
            except GLib.Error:
                callback(None)
                return
            callback(output if proc.get_successful() else None)

        process.communicate_utf8_async(None, None, finish)

    def _refresh(self):
        if not self._binary or not self.get_mapped():
            return
        if self._reading:
            self._refresh_again = True
            return
        self._reading = True
        results = {}

        def collected(key, output):
            try:
                results[key] = json.loads(output) if output is not None else None
            except (TypeError, ValueError):
                results[key] = None
            if len(results) < 3:
                return
            self._reading = False
            if self.get_mapped():
                if any(result is None for result in results.values()):
                    self._show_unavailable("Servidor de áudio indisponível.")
                else:
                    self._message.set_visible(False)
                    self._syncing = True
                    try:
                        for kind, entry in self._entries.items():
                            self._fill(kind, entry, results)
                    finally:
                        self._syncing = False
            if self._refresh_again:
                self._refresh_again = False
                self._schedule_refresh()

        for key, args in (("info", ["info"]), ("sink", ["list", "sinks"]), ("source", ["list", "sources"])):
            self._run(["-f", "json", *args], lambda data, name=key: collected(name, data))

    def _fill(self, kind, entry, snapshot):
        items = devices_from_list(snapshot[kind], kind)
        names = list(items)
        default = snapshot["info"].get(f"default_{kind}_name") or snapshot["info"].get(f"default_{kind}")
        entry["items"] = items
        entry["selected"] = default if default in items else None
        descriptions = [items[name].get("description") or name for name in names]
        labels = [text if len(text) <= 52 else text[:51] + "…" for text in descriptions]
        if names != entry["names"] or labels != entry.get("labels"):
            entry["names"] = names
            entry["labels"] = labels
            entry["device"].set_model(Gtk.StringList.new(labels))
        if kind not in self._changing:
            entry["device"].set_selected(names.index(default) if default in names else Gtk.INVALID_LIST_POSITION)
        entry["device"].set_sensitive(bool(names) and kind not in self._changing)
        entry["device"].set_subtitle(items[default].get("description", default) if default in items else "Nenhum dispositivo padrão")
        device = items.get(default)
        entry["mute"].set_sensitive(device is not None and kind not in self._changing)
        entry["volume"].set_sensitive(device is not None)
        if device is None:
            return
        channels = channel_values(device)
        percentage = round(max(channels, default=0) * 100 / VOLUME_NORMAL)
        boost = has_key(self._sound_settings, "allow-volume-above-100-percent") and self._sound_settings.get_boolean("allow-volume-above-100-percent")
        if kind not in self._volume_timers:
            entry["volume"].get_adjustment().set_upper(max(percentage, 150 if boost else 100))
            entry["volume"].set_value(percentage)
        if kind not in self._changing:
            entry["mute"].set_active(device.get("mute", False))

    def _select_device(self, row, _property, kind):
        entry = self._entries[kind]
        index = row.get_selected()
        if self._syncing or kind in self._changing or index >= len(entry["names"]):
            return
        name = entry["names"][index]
        if name != entry["selected"]:
            self._write(kind, [f"set-default-{kind}", name])

    def _mute_changed(self, row, _property, kind):
        name = self._entries[kind]["selected"]
        if name and not self._syncing and kind not in self._changing:
            self._write(kind, [f"set-{kind}-mute", name, "1" if row.get_active() else "0"])

    def _volume_changed(self, row, _property, kind):
        entry = self._entries[kind]
        name = entry["selected"]
        if self._syncing or name is None:
            return
        if kind in self._volume_timers:
            GLib.source_remove(self._volume_timers[kind])
        value = row.get_value()

        def apply():
            self._volume_timers.pop(kind, None)
            channels = channel_values(entry["items"].get(name, {}))
            self._run([f"set-{kind}-volume", name, *scaled_volume(channels, value)], self._volume_written)
            return GLib.SOURCE_REMOVE

        self._volume_timers[kind] = GLib.timeout_add(100, apply)

    def _volume_written(self, output):
        if output is None:
            self._notify("Não foi possível alterar o volume.")
        self._refresh()

    def _write(self, kind, argv):
        self._changing.add(kind)
        entry = self._entries[kind]
        entry["device"].set_sensitive(False)
        entry["mute"].set_sensitive(False)

        def finished(output):
            self._changing.discard(kind)
            if output is None:
                self._notify("Não foi possível alterar o dispositivo de áudio.")
            self._refresh()

        self._run(argv, finished)
