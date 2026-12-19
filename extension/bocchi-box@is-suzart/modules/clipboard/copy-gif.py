#!/usr/bin/env python3
"""Serve a cached GIF on the clipboard with multi-MIME (portal FileTransfer + URI + image/gif).

Runs headless over XWayland (no mapped window, no focus steal); Mutter bridges all MIME types
to Wayland clients including sandboxed Flatpaks (Discord, etc.) without any flatpak overrides.
Exits automatically as soon as another app takes clipboard ownership or on SIGTERM.
"""
import os
import signal
import sys
from pathlib import Path

os.environ['GDK_BACKEND'] = 'x11'

import gi
gi.require_version('Gdk', '4.0')
gi.require_version('Gtk', '4.0')
from gi.repository import Gdk, Gio, GLib, Gtk
try:
    from gi.repository import GLibUnix
    _signal_add = GLibUnix.signal_add
except Exception:
    _signal_add = GLib.unix_signal_add

PORTAL_BUS = 'org.freedesktop.portal.Documents'
PORTAL_PATH = '/org/freedesktop/portal/documents'
PORTAL_IFACE = 'org.freedesktop.portal.FileTransfer'


def start_portal_transfer(bus, path):
    key = bus.call_sync(
        PORTAL_BUS, PORTAL_PATH, PORTAL_IFACE, 'StartTransfer',
        GLib.Variant('(a{sv})', ({
            'writable': GLib.Variant('b', False),
            'autostop': GLib.Variant('b', False),
        },)),
        GLib.VariantType('(s)'), Gio.DBusCallFlags.NONE, 5000, None,
    ).unpack()[0]

    fd = os.open(path, os.O_RDONLY | os.O_CLOEXEC)
    fd_list = Gio.UnixFDList()
    try:
        idx = fd_list.append(fd)
    finally:
        os.close(fd)

    bus.call_with_unix_fd_list_sync(
        PORTAL_BUS, PORTAL_PATH, PORTAL_IFACE, 'AddFiles',
        GLib.Variant('(saha{sv})', (key, [idx], {})),
        None, Gio.DBusCallFlags.NONE, 5000, fd_list, None,
    )
    return key


def stop_portal_transfer(bus, key):
    if not key:
        return
    try:
        bus.call_sync(
            PORTAL_BUS, PORTAL_PATH, PORTAL_IFACE, 'StopTransfer',
            GLib.Variant('(s)', (key,)),
            None, Gio.DBusCallFlags.NONE, 2000, None,
        )
    except Exception:
        pass


def main():
    if len(sys.argv) < 2:
        return 2
    path = Path(sys.argv[1]).resolve()
    if not path.is_file():
        return 2

    if not Gtk.init_check():
        return 1
    display = Gdk.Display.get_default()
    if not display:
        return 1

    gif_data = path.read_bytes()
    uri = Gio.File.new_for_path(str(path)).get_uri()

    bus = None
    portal_key = None
    providers = []

    try:
        bus = Gio.bus_get_sync(Gio.BusType.SESSION, None)
        portal_key = start_portal_transfer(bus, str(path))
        providers.append(Gdk.ContentProvider.new_for_bytes(
            'application/vnd.portal.filetransfer',
            GLib.Bytes.new(portal_key.encode('utf-8')),
        ))
    except Exception:
        portal_key = None

    providers.extend([
        Gdk.ContentProvider.new_for_bytes(
            'text/uri-list', GLib.Bytes.new(f'{uri}\r\n'.encode('utf-8'))
        ),
        Gdk.ContentProvider.new_for_bytes(
            'x-special/gnome-copied-files', GLib.Bytes.new(f'copy\n{uri}'.encode('utf-8'))
        ),
        Gdk.ContentProvider.new_for_bytes('image/gif', GLib.Bytes.new(gif_data)),
    ])

    clipboard = display.get_clipboard()
    clipboard.set_content(Gdk.ContentProvider.new_union(providers))
    display.flush()

    loop = GLib.MainLoop()

    def quit_loop(*_args):
        if loop.is_running():
            loop.quit()
        return GLib.SOURCE_REMOVE

    clipboard.connect('changed', lambda cb: None if cb.is_local() else quit_loop())
    _signal_add(GLib.PRIORITY_DEFAULT, signal.SIGTERM, quit_loop)
    _signal_add(GLib.PRIORITY_DEFAULT, signal.SIGINT, quit_loop)

    print('READY', flush=True)
    try:
        loop.run()
    finally:
        stop_portal_transfer(bus, portal_key)
    return 0


if __name__ == '__main__':
    sys.exit(main())
