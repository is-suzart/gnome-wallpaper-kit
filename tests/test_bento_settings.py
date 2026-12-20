"""Regression tests for the shared GSettings controls using a GTK display."""

import os
from pathlib import Path
import sys
import unittest

import gi

gi.require_version("Adw", "1")
gi.require_version("Gtk", "4.0")
gi.require_version("Gdk", "4.0")
from gi.repository import Gdk, Gtk

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT / "shared/bento/components"), str(ROOT / "app")]
from bocchi_settings import SettingsPane, settings_for


@unittest.skipUnless(os.environ.get("GSETTINGS_BACKEND") == "memory", "Needs memory backend")
class SettingsRowTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        if not Gtk.init_check() or Gdk.Display.get_default() is None:
            raise unittest.SkipTest("Needs a GTK display")

    def test_unsigned_spin_preserves_values_outside_the_ui_range(self):
        settings = settings_for("org.gnome.desktop.peripherals.keyboard")
        if settings is None:
            self.skipTest("Needs the GNOME keyboard schema")
        self.addCleanup(settings.reset, "delay")
        settings.set_uint("delay", 4000)
        pane = SettingsPane()
        row = pane.setting_int(pane.group("Keyboard"), "delay", "Delay", settings,
                               lower=100, upper=2000, step=10)
        self.assertEqual(settings.get_uint("delay"), 4000)
        self.assertEqual(row.get_value(), 4000)
        row.set_value(750)
        self.assertEqual(settings.get_uint("delay"), 750)
        settings.set_uint("delay", 500)
        self.assertEqual(row.get_value(), 500)
        self.assertEqual(row.get_adjustment().get_upper(), 2000)

    def test_inverted_switch_syncs_both_ways(self):
        settings = settings_for("org.gnome.desktop.notifications")
        if settings is None:
            self.skipTest("Needs the GNOME notifications schema")
        self.addCleanup(settings.reset, "show-banners")
        settings.set_boolean("show-banners", True)
        pane = SettingsPane()
        row = pane.setting_switch(pane.group("Notifications"), "show-banners",
                                  "Do not disturb", settings, invert=True)
        self.assertFalse(row.get_active())
        row.set_active(True)
        self.assertFalse(settings.get_boolean("show-banners"))
        settings.set_boolean("show-banners", True)
        self.assertFalse(row.get_active())

    def test_notification_policies_outlive_their_desktop_entries(self):
        from notifications_page import NotificationsPane

        settings = settings_for("org.gnome.desktop.notifications")
        policy = settings_for("org.gnome.desktop.notifications.application",
                              "/org/gnome/desktop/notifications/application/bocchi-test-missing/")
        if settings is None or policy is None:
            self.skipTest("Needs the GNOME notifications schemas")
        self.addCleanup(settings.reset, "application-children")
        self.addCleanup(policy.reset, "application-id")
        policy.set_string("application-id", "com.bocchi.TestMissingDesktopEntry.desktop")
        settings.set_strv("application-children", ["bocchi-test-missing"])
        pane = NotificationsPane()
        self.assertIn("bocchi-test-missing", pane._app_rows)
