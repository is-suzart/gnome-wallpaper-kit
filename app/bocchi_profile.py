"""Edit the current GNOME account from Bocchi Tweaks."""

import os
from pathlib import Path
from tempfile import TemporaryDirectory

from gi.repository import Adw, Gdk, GdkPixbuf, Gio, GLib, Gtk

ACCOUNTS = "org.freedesktop.Accounts"
USER = f"{ACCOUNTS}.User"
PROPERTIES = "org.freedesktop.DBus.Properties"
AVATAR_KEY = "enable-profile-avatar"
PREVIEW_SIZE = 224
PHOTO_SIZE = 512


class PhotoCrop(Gtk.Window):
    def __init__(self, parent, image, on_apply):
        super().__init__(title="Ajustar foto", transient_for=parent, modal=True, resizable=False)
        self.image = image
        self.width, self.height = image.get_width(), image.get_height()
        self.center = (self.width / 2, self.height / 2)
        self.origin = self.center

        header = Adw.HeaderBar()
        apply = Gtk.Button(label="Aplicar foto")
        apply.add_css_class("suggested-action")

        def apply_photo(_button):
            on_apply(self._crop(PHOTO_SIZE))
            self.close()

        apply.connect("clicked", apply_photo)
        header.pack_end(apply)
        root = Gtk.Box(orientation=Gtk.Orientation.VERTICAL)
        root.append(header)
        self.set_child(root)

        body = Gtk.Box(
            orientation=Gtk.Orientation.VERTICAL, spacing=14,
            margin_top=22, margin_bottom=22, margin_start=22, margin_end=22,
        )
        root.append(body)
        self.preview = Adw.Avatar(size=PREVIEW_SIZE, halign=Gtk.Align.CENTER)
        drag = Gtk.GestureDrag()
        drag.connect("drag-begin", self._drag_begin)
        drag.connect("drag-update", self._drag_update)
        self.preview.add_controller(drag)
        body.append(self.preview)

        hint = Gtk.Label(label="Arraste a foto para ajustar o recorte.", wrap=True)
        hint.add_css_class("dim-label")
        body.append(hint)
        zoom_row = Gtk.Box(spacing=10)
        zoom_row.append(Gtk.Label(label="Zoom"))
        self.zoom = Gtk.Scale.new_with_range(Gtk.Orientation.HORIZONTAL, 1, 3, .05)
        self.zoom.set_hexpand(True)
        self.zoom.update_property([Gtk.AccessibleProperty.LABEL], ["Zoom da foto"])
        self.zoom.connect("value-changed", self._update)
        zoom_row.append(self.zoom)
        body.append(zoom_row)
        self._update()

    def _side(self):
        return max(1, round(min(self.width, self.height) / self.zoom.get_value()))

    def _crop(self, target):
        side = self._side()
        x, y = self.center
        left = max(0, min(round(x - side / 2), self.width - side))
        top = max(0, min(round(y - side / 2), self.height - side))
        square = self.image.new_subpixbuf(left, top, side, side)
        return square.scale_simple(target, target, GdkPixbuf.InterpType.BILINEAR)

    def _update(self, *_):
        half = self._side() / 2
        x, y = self.center
        self.center = (
            max(half, min(x, self.width - half)),
            max(half, min(y, self.height - half)),
        )
        self.preview.set_custom_image(Gdk.Texture.new_for_pixbuf(self._crop(PREVIEW_SIZE)))

    def _drag_begin(self, *_):
        self.origin = self.center

    def _drag_update(self, _gesture, dx, dy):
        scale = self._side() / PREVIEW_SIZE
        x, y = self.origin
        self.center = (x - dx * scale, y - dy * scale)
        self._update()


class ProfilePage(Gtk.Box):
    def __init__(self, window):
        super().__init__(orientation=Gtk.Orientation.VERTICAL, spacing=12)
        self.window = window
        self._account = None
        self._connecting = False
        self._busy = False
        self._real_name = None
        self._refreshing = False
        self._refresh_pending = False

        card, content = window._make_card(hero=True, spacing=14, pad=18)
        heading = Gtk.Box(spacing=16)
        self.avatar = Adw.Avatar(size=80, show_initials=True, text=GLib.get_user_name())
        heading.append(self.avatar)
        identity = Gtk.Box(
            orientation=Gtk.Orientation.VERTICAL, spacing=5, valign=Gtk.Align.CENTER,
        )
        title = Gtk.Label(label="Meu perfil", xalign=0)
        title.add_css_class("bocchi-hero-title")
        identity.append(title)
        user = Gtk.Label(label=f"@{GLib.get_user_name()}", xalign=0, selectable=True)
        user.add_css_class("bocchi-sub")
        identity.append(user)
        self.photo = window._make_pill_button(
            "Escolher foto…", icon_name="document-open-symbolic", on_click=self._choose_photo,
        )
        self.photo.set_halign(Gtk.Align.START)
        identity.append(self.photo)
        heading.append(identity)
        content.append(heading)
        self.append(card)

        card, content = window._make_card(spacing=12)
        account = Adw.PreferencesGroup(title="Conta do GNOME")
        self.name = Adw.EntryRow(title="Nome de exibição")
        self.save_name = window._make_pill_button(
            "Salvar nome", primary=True, on_click=lambda *_: self._save_name(),
        )
        self.save_name.set_valign(Gtk.Align.CENTER)
        self.name.add_suffix(self.save_name)
        self.name.connect("changed", lambda *_: self._sync_controls())
        self.name.connect("entry-activated", lambda *_: self._save_name())
        account.add(self.name)
        content.append(account)
        self.account_status = Gtk.Label(xalign=0, wrap=True)
        self.account_status.add_css_class("bocchi-sub")
        content.append(self.account_status)
        self.append(card)

        settings = window.box_settings
        if settings is not None and settings.props.settings_schema.has_key(AVATAR_KEY):
            card, content = window._make_card()
            group = Adw.PreferencesGroup(title="Configurações rápidas")
            row = Adw.SwitchRow(
                title="Mostrar foto da conta", subtitle="Clique na foto para abrir Meu perfil",
            )
            settings.bind(AVATAR_KEY, row, "active", Gio.SettingsBindFlags.DEFAULT)
            group.add(row)
            content.append(group)
            self.append(card)

        self._sync_controls()
        self.connect("map", self._connect_account)

    def _sync_controls(self):
        ready = self._real_name is not None and not self._busy
        self.photo.set_sensitive(ready)
        self.name.set_sensitive(ready)
        name = self.name.get_text().strip()
        self.save_name.set_sensitive(ready and bool(name) and name != self._real_name)

    def _connect_account(self, *_):
        if self._account is not None:
            self._refresh()
        elif not self._connecting:
            self._connecting = True
            self.account_status.set_label("Carregando perfil…")
            Gio.bus_get(Gio.BusType.SYSTEM, None, self._bus_ready)

    def _bus_ready(self, _source, result):
        try:
            bus = Gio.bus_get_finish(result)
        except GLib.Error as error:
            self._unavailable(error)
            return
        bus.call(
            ACCOUNTS, "/org/freedesktop/Accounts", ACCOUNTS, "FindUserById",
            GLib.Variant("(x)", (os.getuid(),)), GLib.VariantType.new("(o)"),
            Gio.DBusCallFlags.NONE, 5000, None, self._user_found,
        )

    def _user_found(self, bus, result):
        try:
            path, = bus.call_finish(result).unpack()
        except GLib.Error as error:
            self._unavailable(error)
            return
        Gio.DBusProxy.new(
            bus, Gio.DBusProxyFlags.DO_NOT_LOAD_PROPERTIES, None,
            ACCOUNTS, path, USER, None, self._proxy_ready,
        )

    def _proxy_ready(self, _source, result):
        try:
            self._account = Gio.DBusProxy.new_finish(result)
        except GLib.Error as error:
            self._unavailable(error)
            return
        self._connecting = False
        self._account.connect("g-signal", self._account_signal)
        self._refresh()

    def _account_signal(self, _proxy, _sender, signal, _params):
        if signal == "Changed":
            self._refresh()

    def _refresh(self):
        if self._refreshing:
            self._refresh_pending = True
            return
        self._refreshing = True
        self._account.get_connection().call(
            ACCOUNTS, self._account.get_object_path(), PROPERTIES, "GetAll",
            GLib.Variant("(s)", (USER,)), GLib.VariantType.new("(a{sv})"),
            Gio.DBusCallFlags.NONE, 5000, None, self._profile_loaded,
        )

    def _profile_loaded(self, bus, result):
        self._refreshing = False
        try:
            data, = bus.call_finish(result).unpack()
        except GLib.Error as error:
            self._unavailable(error)
        else:
            previous = self._real_name
            self._real_name = data.get("RealName") or ""
            if previous is None or self.name.get_text() == previous:
                self.name.set_text(self._real_name)
            self.avatar.set_text(self._real_name or GLib.get_user_name())
            path = data.get("IconFile") or ""
            try:
                photo = GdkPixbuf.Pixbuf.new_from_file_at_scale(path, 160, 160, True) if path else None
            except GLib.Error:
                photo = None
            self.avatar.set_custom_image(Gdk.Texture.new_for_pixbuf(photo) if photo else None)
            self.account_status.set_label("")
            self.account_status.set_visible(False)
            self._sync_controls()
        if self._refresh_pending:
            self._refresh_pending = False
            self._refresh()

    def _unavailable(self, error):
        self._connecting = False
        self._real_name = None
        self._sync_controls()
        self.account_status.set_visible(True)
        self.account_status.set_label("Não foi possível carregar a conta do GNOME.")
        self.account_status.set_tooltip_text(error.message)

    def _save_name(self):
        if self.save_name.get_sensitive():
            name = self.name.get_text().strip()
            self.name.set_text(name)
            self._write("SetRealName", name, "Nome atualizado.")

    def _choose_photo(self, *_):
        dialog = Gtk.FileDialog(title="Escolher foto de perfil")
        image_filter = Gtk.FileFilter(name="Imagens")
        image_filter.add_pixbuf_formats()
        filters = Gio.ListStore.new(Gtk.FileFilter)
        filters.append(image_filter)
        dialog.set_filters(filters)
        dialog.open(self.window, None, self._photo_selected)

    def _photo_selected(self, dialog, result):
        try:
            file = dialog.open_finish(result)
        except GLib.Error as error:
            if not any(error.matches(Gtk.DialogError.quark(), code) for code in
                       (Gtk.DialogError.DISMISSED, Gtk.DialogError.CANCELLED)):
                self.window._toast(f"Não foi possível abrir a foto: {error.message}")
            return
        self._busy = True
        self._sync_controls()
        file.read_async(GLib.PRIORITY_DEFAULT, None, self._photo_stream)

    def _photo_stream(self, file, result):
        try:
            stream = file.read_finish(result)
        except GLib.Error as error:
            self._photo_failed(error)
            return
        GdkPixbuf.Pixbuf.new_from_stream_at_scale_async(
            stream, 1600, 1600, True, None, self._photo_decoded, stream,
        )

    def _photo_decoded(self, _source, result, stream):
        stream.close_async(GLib.PRIORITY_DEFAULT, None, None)
        try:
            image = GdkPixbuf.Pixbuf.new_from_stream_finish(result).apply_embedded_orientation()
        except GLib.Error as error:
            self._photo_failed(error)
            return
        self._busy = False
        self._sync_controls()
        PhotoCrop(self.window, image, self._save_photo).present()

    def _photo_failed(self, error):
        self._busy = False
        self._sync_controls()
        self.window._toast(f"Não foi possível ler a foto: {error.message}")

    def _save_photo(self, pixbuf):
        try:
            directory = TemporaryDirectory(prefix="bocchi-avatar-")
            path = str(Path(directory.name) / "avatar.png")
            pixbuf.savev(path, "png", [], [])
        except (GLib.Error, OSError) as error:
            self.window._toast(f"Não foi possível preparar a foto: {error}")
            return
        # AccountsService reads the file after authorizing the request.
        self._write("SetIconFile", path, "Foto atualizada.", directory)

    def _write(self, method, value, success, directory=None):
        self._busy = True
        self._sync_controls()
        self._account.call(
            method, GLib.Variant("(s)", (value,)),
            Gio.DBusCallFlags.ALLOW_INTERACTIVE_AUTHORIZATION, 120000,
            None, self._write_finished, (success, directory),
        )

    def _write_finished(self, proxy, result, data):
        success, directory = data
        self._busy = False
        self._sync_controls()
        try:
            proxy.call_finish(result)
        except GLib.Error as error:
            self.window._toast(f"Não foi possível atualizar o perfil: {error.message}")
            return
        finally:
            if directory is not None:
                directory.cleanup()
        self.window._toast(success)
        self._refresh()
