"""Run with GSETTINGS_BACKEND=memory python3 -m unittest discover -s tests."""
import os
from pathlib import Path
import sys
import tempfile
import time
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "app"))
from gi.repository import Gio, GLib
from nav_routes import SearchIndex, resolve_route
from windows_settings import WindowsSettings, CENTER_KEY, DOUBLE_KEY, ATTACH_KEY
from window_style_state import WindowStyleState, default_layout, parse_layout


class FakeWindow:
    def __init__(self):
        self.style = {"panel": "island", "window_frame": "outline",
                      "border_width": 2, "window_buttons": "graphite"}
        self.buttons = {"side": "left", "minimize": True, "maximize": True}

    def _sync_ui_from_state(self):
        pass

    def _set_style_value(self, key, value):
        if key == "_button_side":
            self.buttons["side"] = value
        else:
            self.style[key] = value

    def _on_button_toggle(self, key, value):
        self.buttons[key] = value


class SearchTests(unittest.TestCase):
    def test_aliases_and_accented_terms(self):
        self.assertEqual(resolve_route("APARÊNCIA"), "appearance")
        self.assertEqual(resolve_route("apps"), "apps")
        index = SearchIndex()
        index.register("scale", "Escala do texto", page="fonts", terms=("tamanho",))
        index.register("display", "Tela", panel="display", terms=("escala",))
        self.assertEqual({x["id"] for x in index.search("escala")}, {"scale", "display"})


@unittest.skipUnless(os.environ.get("GSETTINGS_BACKEND") == "memory", "Needs memory backend")
class SettingsTests(unittest.TestCase):
    def test_external_updates_and_reset_preserve_tiling(self):
        settings = WindowsSettings()
        mutter = Gio.Settings.new("org.gnome.mutter")
        events = []
        settings.connect_changed(events.append)
        mutter.set_boolean("edge-tiling", True)
        settings.set(CENTER_KEY, True)
        mutter.set_boolean(ATTACH_KEY, True)
        settings.set(DOUBLE_KEY, "toggle-maximize-vertically")
        self.assertTrue(settings.get(ATTACH_KEY))
        self.assertIn(ATTACH_KEY, events)
        settings.reset_page()
        self.assertTrue(all(settings.is_default(k) for k in (CENTER_KEY, ATTACH_KEY, DOUBLE_KEY)))
        self.assertTrue(mutter.get_boolean("edge-tiling"))
        settings.disconnect()

    def test_default_layout_matches_schema(self):
        schema = Gio.SettingsSchemaSource.get_default().lookup("org.gnome.desktop.wm.preferences", True)
        raw = schema.get_key("button-layout").get_default_value().get_string()
        self.assertEqual(default_layout(), parse_layout(raw))

    def test_restore_preserves_other_style_and_local_pending(self):
        window = FakeWindow()
        state = WindowStyleState(window)
        state.note_local("window_frame", "none")
        state.apply_external_style({"window_frame": "shadow"})
        self.assertEqual(window.style["window_frame"], "outline")
        state.restore_defaults()
        self.assertEqual(window.style["panel"], "island")
        self.assertEqual(window.buttons, default_layout())

    def test_monitor_follows_repeated_atomic_replacement(self):
        window = FakeWindow()
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "style.json"
            path.write_text('{}')
            state = WindowStyleState(window, path=path)
            state.watch()
            for frame in ("shadow", "none"):
                temp = path.with_suffix('.tmp')
                temp.write_text('{"window_frame": "' + frame + '"}')
                temp.replace(path)
                deadline = time.monotonic() + 1
                while time.monotonic() < deadline and window.style["window_frame"] != frame:
                    while GLib.MainContext.default().pending():
                        GLib.MainContext.default().iteration(False)
                    time.sleep(.01)
                self.assertEqual(window.style["window_frame"], frame)
            state.stop()
