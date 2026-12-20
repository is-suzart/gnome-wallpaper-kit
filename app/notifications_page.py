"""Notification policies for the GNOME session and registered apps."""

import re

from gi.repository import Adw, Gio, GLib, Gtk

from bocchi_settings import SettingsPane, bound_switch, has_key, settings_for

SCHEMA = "org.gnome.desktop.notifications"
APP_PATH = "/org/gnome/desktop/notifications/application/"
APP_OPTIONS = (
    ("enable", "Permitir notificações"),
    ("show-banners", "Mostrar banners"),
    ("enable-sound-alerts", "Tocar sons"),
    ("show-in-lock-screen", "Mostrar na tela bloqueada"),
    ("details-in-lock-screen", "Mostrar conteúdo na tela bloqueada"),
)


class NotificationsPane(SettingsPane):
    def __init__(self):
        super().__init__()
        self._settings = settings_for(SCHEMA)
        self._app_rows = {}
        global_group = self.group("Notificações")
        if self._settings is None:
            global_group.set_description("A política de notificações está indisponível nesta sessão.")
            return
        self.setting_switch(global_group, "show-banners", "Não perturbe", self._settings, invert=True,
                            subtitle="Silencia os banners. As notificações continuam no histórico.")
        self.setting_switch(global_group, "show-in-lock-screen", "Mostrar na tela bloqueada", self._settings)

        if has_key(self._settings, "application-children"):
            self._apps = self.remember("notification-apps", self.group("Por aplicativo"))
            self._settings.connect("changed::application-children", self._refresh_apps)
            self._refresh_apps()

    def _refresh_apps(self, *_args):
        entries = []
        for key in set(self._settings.get_strv("application-children")):
            if re.fullmatch(r"[A-Za-z0-9_-]+", key) is None:
                continue
            settings = settings_for(SCHEMA + ".application", APP_PATH + key + "/")
            if not has_key(settings, "application-id"):
                continue
            app_id = settings.get_string("application-id")
            desktop = None
            if app_id:
                try:
                    desktop = Gio.DesktopAppInfo.new(app_id)
                except TypeError:
                    # The notification policy can outlive its desktop entry.
                    pass
            title = desktop.get_display_name() if desktop else (app_id.removesuffix(".desktop") or key)
            entries.append((title, key, settings, desktop))

        keys = {key for _, key, _, _ in entries}
        for key in set(self._app_rows) - keys:
            self._apps.remove(self._app_rows.pop(key))
        for title, key, settings, desktop in sorted(entries, key=lambda item: (item[0].casefold(), item[1])):
            if key in self._app_rows:
                continue
            row = Adw.ExpanderRow(title=GLib.markup_escape_text(title))
            if desktop and desktop.get_icon():
                row.add_prefix(Gtk.Image.new_from_gicon(desktop.get_icon()))
            for name, label in APP_OPTIONS:
                switch = bound_switch(settings, name, label)
                if switch is not None:
                    row.add_row(switch)
            self._apps.add(row)
            self._app_rows[key] = row
        self._apps.set_description("" if entries else "Os aplicativos aparecem após enviar notificações.")
