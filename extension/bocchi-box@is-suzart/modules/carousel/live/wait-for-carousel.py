"""Start wwe only after Wallpaper Carousel has attached its renderers."""

from pathlib import Path
import time

from gi.repository import Gio, GLib

SCHEMA = "org.gnome.shell.extensions.wallpaper-carousel"
SHELL = "org.gnome.Shell"
CAROUSEL = "org.alicerce.WallpaperCarousel"
PATH = "/org/alicerce/WallpaperCarousel"
EXTENSIONS = "org.gnome.Shell.Extensions"
CAROUSEL_UUID = "bocchi-box@is-suzart"
LEGACY_UUID = "wayland-wallpaperengine@bhuwanjoshi-01.github.io"


def extension_info(bus, uuid):
    result = bus.call_sync(
        EXTENSIONS, "/org/gnome/Shell/Extensions", EXTENSIONS, "GetExtensionInfo",
        GLib.Variant("(s)", (uuid,)), GLib.VariantType.new("(a{sv})"),
        Gio.DBusCallFlags.NONE, 500, None,
    )
    return result.unpack()[0]


def previous_session_is_running(bus):
    # GNOME cannot reload the installed JS in place. Keep existing v3 sessions
    # working until the next login loads the integrated renderer.
    current = extension_info(bus, CAROUSEL_UUID)
    return (current.get("version") == 3 and current.get("state") == 1
            and extension_info(bus, LEGACY_UUID).get("state") == 1)


def main():
    schema_dir = next(
        (p / "schemas" for p in Path(__file__).resolve().parents if (p / "schemas").is_dir()),
        Path(__file__).resolve().parents[3] / "schemas",
    )
    sources = Gio.SettingsSchemaSource.new_from_directory(
        str(schema_dir), Gio.SettingsSchemaSource.get_default(), False,
    )
    settings = Gio.Settings.new_full(sources.lookup(SCHEMA, False), None, None)
    bus = Gio.bus_get_sync(Gio.BusType.SESSION, None)
    deadline = time.monotonic() + 20
    while settings.get_boolean("engine-enabled") and time.monotonic() < deadline:
        try:
            result = bus.call_sync(SHELL, PATH, CAROUSEL, "RendererReady", None,
                                   GLib.VariantType.new("(b)"), Gio.DBusCallFlags.NONE, 500, None)
            if result.unpack()[0]:
                return 0
        except GLib.Error:
            try:
                if previous_session_is_running(bus):
                    return 0
            except GLib.Error:
                pass
        time.sleep(0.25)
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
