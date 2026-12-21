"""Run with GSETTINGS_BACKEND=memory python3 -m unittest discover -s tests."""
import os
from pathlib import Path
import sys
from types import SimpleNamespace
import unittest
from unittest.mock import patch

import gi

gi.require_version("Gtk", "4.0")
gi.require_version("Adw", "1")
gi.require_version("Gdk", "4.0")
from gi.repository import Gdk, GLib, Gtk  # noqa: E402

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "app"))
sys.path.insert(0, str(ROOT / "shared/bento/components"))

import input_sources as ins  # noqa: E402
import keyboard_shortcuts as ks  # noqa: E402
import shortcuts_page as editor  # noqa: E402
from input_chooser import SourceChooser  # noqa: E402

needs_memory = unittest.skipUnless(os.environ.get("GSETTINGS_BACKEND") == "memory", "Needs memory backend")

RULES = """<?xml version="1.0" encoding="UTF-8"?>
<xkbConfigRegistry version="1.1">
  <layoutList>
    <layout>
      <configItem>
        <name>br</name>
        <shortDescription>pt</shortDescription>
        <description>Portuguese (Brazil)</description>
        <languageList><lang ISO639Id="por"/></languageList>
      </configItem>
      <variantList>
        <variant>
          <configItem>
            <name>nativo</name>
            <description>Portuguese (Brazil, Nativo)</description>
          </configItem>
        </variant>
      </variantList>
    </layout>
  </layoutList>
</xkbConfigRegistry>
"""


class FakeSettings:
    """Gio.Settings stand-in for locked keys and schemas that are not installed."""

    def __init__(self, *, keys=("sources",), writable=True):
        self._keys = set(keys)
        self._writable = writable
        self.values = {}
        self.props = SimpleNamespace(settings_schema=SimpleNamespace(
            has_key=self._keys.__contains__,
            get_key=lambda _key: SimpleNamespace(
                get_value_type=lambda: SimpleNamespace(dup_string=lambda: "as")),
        ))

    def is_writable(self, key):
        return self._writable

    def get_value(self, key):
        return self.values.get(key, GLib.Variant("a(ss)", []))

    def get_strv(self, key):
        return []

    def set_value(self, key, value):
        if not self._writable:
            return False
        self.values[key] = value
        return True


class LayoutCatalogTests(unittest.TestCase):
    def test_parse_rules_reads_layouts_and_variants(self):
        self.assertEqual(ins.parse_rules(RULES), {
            "br": ("Portuguese (Brazil)", "pt"),
            "br+nativo": ("Portuguese (Brazil, Nativo)", ""),
        })

    def test_catalog_uses_the_injected_loader(self):
        catalog = ins.LayoutCatalog(loader=lambda: {"br": ("Portuguese (Brazil)", "pt")})
        self.assertEqual(catalog.describe("br")[1], "pt")
        self.assertIsNone(catalog.describe("zz"))

    def test_installed_catalog_lists_common_layouts(self):
        names = ins.LayoutCatalog().names()
        if not names:
            self.skipTest("No XKB layout source available")
        self.assertIn("us", names)
        self.assertIn("br", names)


@needs_memory
class InputSourcesTests(unittest.TestCase):
    def setUp(self):
        self.sources = ins.InputSources()
        self._set([("xkb", "br")])

    def _set(self, pairs):
        self.sources.settings.set_value(ins.SOURCES_KEY, GLib.Variant("a(ss)", pairs))

    def test_add_reorder_and_remove(self):
        self.assertTrue(self.sources.add("xkb", "us"))
        self.assertTrue(self.sources.add("ibus", "libpinyin"))
        self.assertEqual(self.sources.raw(), [("xkb", "br"), ("xkb", "us"), ("ibus", "libpinyin")])
        self.assertTrue(self.sources.move(2, -1))
        self.assertEqual(self.sources.raw(), [("xkb", "br"), ("ibus", "libpinyin"), ("xkb", "us")])
        self.assertFalse(self.sources.move(0, -1))
        self.assertFalse(self.sources.move(2, 1))
        self.assertTrue(self.sources.remove(1))
        self.assertEqual(self.sources.raw(), [("xkb", "br"), ("xkb", "us")])

    def test_duplicate_and_last_source_are_refused(self):
        self.assertFalse(self.sources.add("xkb", "br"))
        self.assertFalse(self.sources.remove(0))
        self.assertFalse(self.sources.remove(5))
        self.assertEqual(self.sources.raw(), [("xkb", "br")])

    def test_entries_name_layouts_and_keep_other_types(self):
        catalog = ins.LayoutCatalog(loader=lambda: {"br": ("Portuguese (Brazil)", "pt")})
        sources = ins.InputSources(catalog=catalog)
        self._set([("xkb", "br"), ("ibus", "libpinyin"), ("xkb", "zz")])
        entries = sources.entries()
        self.assertIn(entries[0].name, ("Portuguese (Brazil)", "Português (Brasil)"))
        self.assertEqual(entries[0].detail, "Layout do teclado · br")
        self.assertEqual((entries[1].name, entries[1].detail), ("libpinyin", "Método de entrada · ibus"))
        self.assertEqual((entries[2].name, entries[2].detail), ("zz", "Layout do teclado · zz"))

    def test_locked_and_missing_settings(self):
        locked = ins.InputSources(settings=FakeSettings(writable=False))
        self.assertTrue(locked.available)
        self.assertFalse(locked.writable)
        self.assertFalse(locked.add("xkb", "us"))
        missing = ins.InputSources()
        missing.settings = None
        self.assertFalse(missing.available)
        self.assertEqual(missing.entries(), [])
        self.assertFalse(missing.add("xkb", "us"))


class AcceleratorTests(unittest.TestCase):
    def test_parse_accel_normalises_modifiers_and_case(self):
        self.assertEqual(ks.parse_accel("<Primary><Alt>t"), ks.parse_accel("<Control><Alt>T"))
        self.assertEqual(ks.parse_accel("<Super>v"), ks.parse_accel("<Super>V"))
        self.assertIsNone(ks.parse_accel(""))
        self.assertIsNone(ks.parse_accel("firefox"))
        self.assertIsNone(ks.parse_accel(None))

    def test_capture_requires_a_modifier_for_plain_keys(self):
        control = Gdk.ModifierType.CONTROL_MASK
        alt = Gdk.ModifierType.ALT_MASK
        self.assertEqual(ks.accel_from_event(Gdk.KEY_t, control | alt), "<Control><Alt>t")
        self.assertIsNone(ks.accel_from_event(Gdk.KEY_t, 0))
        self.assertIsNone(ks.accel_from_event(Gdk.KEY_t, Gdk.ModifierType.SHIFT_MASK))
        self.assertIsNone(ks.accel_from_event(Gdk.KEY_Super_L, Gdk.ModifierType.SUPER_MASK))
        self.assertIsNone(ks.accel_from_event(Gdk.KEY_Tab, 0))
        self.assertIsNone(ks.accel_from_event(Gdk.KEY_ISO_Left_Tab, Gdk.ModifierType.SHIFT_MASK))
        self.assertEqual(ks.accel_from_event(Gdk.KEY_Tab, alt), "<Alt>Tab")
        self.assertEqual(ks.accel_from_event(Gdk.KEY_Tab, Gdk.ModifierType.SUPER_MASK), "<Super>Tab")
        self.assertEqual(ks.accel_from_event(Gdk.KEY_F5, 0), "F5")


@needs_memory
class ShortcutTests(unittest.TestCase):
    def test_catalog_lists_only_editable_installed_keys(self):
        entries = list(ks.catalog_entries())
        listed = {(schema_id, key) for _section, schema_id, key, _label in entries}
        self.assertIn((ks.WM, "close"), listed)
        self.assertIn((ks.MEDIA_KEYS, "volume-up"), listed)
        self.assertNotIn((ks.MEDIA_KEYS, ks.CUSTOM_LIST_KEY), listed)
        self.assertEqual(entries[0][0], "Janelas")
        for _section, schema_id, key, label in entries:
            self.assertTrue(ks.has_key(ks.settings_for(schema_id), key))
            self.assertFalse(key.endswith("-static"))
            self.assertFalse(key.startswith("switch-to-session"))
            self.assertTrue(label)

    def test_conflicts_cover_gnome_and_bocchi(self):
        wm = ks.settings_for(ks.WM)
        wm.set_strv("close", ["<Ctrl><Alt>g"])
        found = ks.find_conflicts("<Primary><Alt>G")
        self.assertEqual([(binding.origin, binding.key) for binding in found], [("GNOME", "close")])
        self.assertEqual(ks.find_conflicts("<Primary><Alt>G", ignore=(ks.WM, "close")), [])
        extension = ks.extension_settings("org.gnome.shell.extensions.wallpaper-carousel")
        if extension is None:
            self.skipTest("Extension schemas are not installed")
        extension.set_strv("toggle-carousel", ["<Ctrl><Alt>g"])
        self.assertEqual({binding.origin for binding in ks.find_conflicts("<Ctrl><Alt>g")},
                         {"GNOME", "Bocchi"})

    def test_static_conflicts_are_flagged(self):
        media = ks.settings_for(ks.MEDIA_KEYS)
        if not ks.has_key(media, "volume-up-static"):
            self.skipTest("This schema has no static hardware keys")
        found = [binding for binding in ks.find_conflicts("XF86AudioRaiseVolume") if binding.static]
        self.assertTrue(found)
        self.assertEqual(found[0].key, "volume-up-static")
        self.assertFalse(ks.clear_conflict(found[0], "XF86AudioRaiseVolume"))

    def test_clear_conflict_keeps_other_combinations(self):
        wm = ks.settings_for(ks.WM)
        wm.set_strv("switch-applications", ["<Super>Tab", "<Alt>Tab"])
        binding = ks.Binding(wm, "switch-applications", "Alternar aplicativos", "GNOME")
        self.assertTrue(ks.clear_conflict(binding, "<Super>Tab"))
        self.assertEqual(wm.get_strv("switch-applications"), ["<Alt>Tab"])

    def test_custom_shortcuts_crud(self):
        custom = ks.CustomKeybindings()
        self.assertTrue(custom.available)
        custom.settings.set_strv(ks.CUSTOM_LIST_KEY, [])
        path = custom.create("Meu atalho", "echo ola", "<Ctrl><Alt>m")
        self.assertEqual(path, f"{ks.CUSTOM_BASE}/custom0/")
        self.assertEqual(custom.paths(), [path])
        entry = custom.entries()[0]
        self.assertEqual((entry.name, entry.command, entry.bindings),
                         ("Meu atalho", "echo ola", ["<Ctrl><Alt>m"]))
        conflicts = ks.find_conflicts("<Ctrl><Alt>m", custom=custom)
        self.assertEqual([(binding.label, binding.origin, binding.path) for binding in conflicts],
                         [("Meu atalho", "GNOME", path)])
        self.assertEqual(custom.create("Segundo", "true"), f"{ks.CUSTOM_BASE}/custom1/")
        self.assertTrue(custom.update(path, "Outro", "echo tchau"))
        self.assertTrue(custom.set_bindings(path, ["<Ctrl><Alt>n"]))
        entry = next(item for item in custom.entries() if item.path == path)
        self.assertEqual((entry.name, entry.command, entry.bindings),
                         ("Outro", "echo tchau", ["<Ctrl><Alt>n"]))
        self.assertTrue(custom.set_bindings(path, []))
        self.assertEqual(next(item for item in custom.entries() if item.path == path).bindings, [])
        self.assertTrue(custom.remove(path))
        self.assertEqual(custom.paths(), [f"{ks.CUSTOM_BASE}/custom1/"])
        self.assertFalse(custom.remove(path))

    def test_individual_reset_keeps_other_keys(self):
        wm = ks.settings_for(ks.WM)
        wm.set_strv("close", ["<Alt>F5"])
        wm.set_strv("maximize", ["<Super>F10"])
        self.assertTrue(ks.reset_binding(wm, "close"))
        self.assertTrue(ks.is_default_binding(wm, "close"))
        self.assertFalse(ks.is_default_binding(wm, "maximize"))
        self.assertEqual(wm.get_strv("maximize"), ["<Super>F10"])

    def test_locked_key_cannot_be_written(self):
        locked = FakeSettings(keys=("close",), writable=False)
        self.assertFalse(ks.set_binding(locked, "close", ["<Alt>F5"]))
        self.assertFalse(ks.reset_binding(locked, "close"))
        self.assertEqual(ks.bindings_of(locked, "close"), [])

    def test_failed_write_restores_released_bindings(self):
        wm = ks.settings_for(ks.WM)
        for key in ("close", "maximize"):
            self.addCleanup(wm.reset, key)
        accel = "<Ctrl><Alt>F9"
        original = [accel, "<Super>F6", "legacy-value"]
        wm.set_strv("close", original)
        target = _KeyPolicy(wm, rejected={"maximize"})
        conflicts = ks.plan_conflicts([accel], ignore=(ks.WM, "maximize"))
        self.assertFalse(ks.apply_binding_change(target, "maximize", wm.get_value("maximize"),
                                                 [accel], conflicts))
        self.assertEqual(wm.get_strv("close"), original)
        self.assertNotIn(accel, wm.get_strv("maximize"))


class _KeyPolicy:
    """Simulate a read-only key or a failed GSettings write."""

    def __init__(self, settings, *, locked=(), rejected=()):
        self._settings = settings
        self._locked = locked
        self._rejected = rejected

    def __getattr__(self, name):
        return getattr(self._settings, name)

    def is_writable(self, key):
        return key not in self._locked and self._settings.is_writable(key)

    def set_value(self, key, value):
        return key not in self._rejected and self._settings.set_value(key, value)


@needs_memory
class EditorTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        if not Gtk.init_check() or Gdk.Display.get_default() is None:
            raise unittest.SkipTest("Needs a GTK display")

    def setUp(self):
        self.wm = ks.settings_for(ks.WM)
        for key in ("close", "maximize"):
            self.addCleanup(self.wm.reset, key)
        self.close = editor._Target(self.wm, "close", "Fechar")
        self.maximize = editor._Target(self.wm, "maximize", "Maximizar")
        self.messages = []
        self.pane = editor.ShortcutsPane(self.messages.append)
        self.accel = "<Ctrl><Alt>F9"

    def test_restoring_default_confirms_and_clears_collision(self):
        original = self.wm.get_default_value("close")
        default = ks.default_bindings(self.wm, "close")[0]
        self.wm.set_strv("close", [self.accel])
        self.wm.set_strv("maximize", [default, "<Super>F8"])
        with patch.object(editor, "confirm") as confirm:
            self.pane._reset(self.close)
            self.assertEqual(self.wm.get_strv("close"), [self.accel])
            confirm.call_args.args[3]()
        self.assertEqual(self.wm.get_value("close"), original)
        self.assertEqual(self.wm.get_strv("maximize"), ["<Super>F8"])
        self.assertIsNone(self.wm.get_user_value("close"))

    def test_read_only_conflict_blocks_reassignment(self):
        self.wm.set_strv("close", [self.accel])
        self.wm.set_strv("maximize", [])
        locked = ks.Binding(_KeyPolicy(self.wm, locked={"close"}), "close", "Fechar", "GNOME")
        with patch.object(ks, "system_bindings", return_value=[(self.accel, locked)]), \
                patch.object(editor, "show_message") as alert, patch.object(editor, "confirm") as confirm:
            self.pane._apply_capture(self.maximize, self.accel, None, self.wm.get_value("maximize"))
        alert.assert_called_once()
        confirm.assert_not_called()
        self.assertEqual(self.wm.get_strv("maximize"), [])
        self.assertEqual(self.wm.get_strv("close"), [self.accel])

    def test_external_change_before_accepting_conflict_keeps_both_keys(self):
        self.wm.set_strv("maximize", ["<Super>F8"])
        self.wm.set_strv("close", [self.accel])
        with patch.object(editor, "confirm") as confirm:
            self.pane._apply_capture(self.maximize, self.accel, 0, self.wm.get_value("maximize"))
            self.wm.set_strv("maximize", [])
            confirm.call_args.args[3]()
        self.assertEqual(self.wm.get_strv("maximize"), [])
        self.assertEqual(self.wm.get_strv("close"), [self.accel])
        self.assertTrue(self.messages)

    def test_chooser_enter_skips_inactive_rows_and_uses_selection(self):
        catalog = ins.LayoutCatalog(loader=lambda: {
            "us": ("A (already added)", "en"), "br": ("B (Brazil)", "pt"), "es": ("C (Spanish)", "es"),
        })
        sources = ins.InputSources(catalog=catalog)
        if not sources.available:
            self.skipTest("Needs the GNOME input-sources schema")
        self.addCleanup(sources.settings.reset, ins.SOURCES_KEY)
        sources.settings.set_value(ins.SOURCES_KEY, GLib.Variant("a(ss)", [("xkb", "us")]))
        window = Gtk.Window()
        self.addCleanup(window.close)
        window.present()
        dialog = SourceChooser(sources, self.messages.append)
        dialog.open(window)
        first = dialog.list.get_selected_row()
        self.assertEqual(dialog._ids[first], "br")
        dialog.list.select_row(dialog._visible()[1])
        dialog._activate_first()
        self.assertEqual(sources.raw(), [("xkb", "us"), ("xkb", "es")])
