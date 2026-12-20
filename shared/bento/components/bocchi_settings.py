"""Reusable Libadwaita rows backed by GSettings and named preferences panes."""

from gi.repository import Adw, Gio, GLib, Gtk

from bocchi_grouped_list import BentoPreferencesGroup


def settings_for(schema_id, path=None):
    source = Gio.SettingsSchemaSource.get_default()
    schema = source.lookup(schema_id, True) if source else None
    if schema is None or (schema.get_path() is None and path is None):
        return None
    return Gio.Settings.new_full(schema, None, path)


def has_key(settings, key):
    return settings is not None and settings.props.settings_schema.has_key(key)


def bound_switch(settings, key, title, *, subtitle=None, invert=False):
    if not has_key(settings, key):
        return None
    row = Adw.SwitchRow(title=title, subtitle=subtitle or "")
    flags = Gio.SettingsBindFlags.INVERT_BOOLEAN if invert else Gio.SettingsBindFlags.DEFAULT
    settings.bind(key, row, "active", flags)
    return row


def add_action_button(row, label, activate):
    button = Gtk.Button(label=label, valign=Gtk.Align.CENTER)
    button.add_css_class("bocchi-pill-tonal")
    row.add_suffix(button)
    button.connect("clicked", lambda *_args: activate())
    return button


class SettingsPane(Gtk.Box):
    def __init__(self):
        super().__init__(orientation=Gtk.Orientation.VERTICAL, spacing=18)
        self.controls = {}

    def group(self, title, description=None):
        group = BentoPreferencesGroup(title=title, description=description or "")
        self.append(group)
        return group

    def remember(self, key, row):
        self.controls[key] = row
        return row

    def _add(self, group, key, row):
        if row is not None:
            group.add(self.remember(key, row))
        return row

    def setting_switch(self, group, key, label, settings, *, subtitle=None, invert=False):
        return self._add(group, key, bound_switch(settings, key, label, subtitle=subtitle, invert=invert))

    def _choice(self, group, key, label, settings, choices, getter, setter, subtitle):
        if not has_key(settings, key):
            return None
        values, labels = zip(*choices)
        row = self._add(group, key, Adw.ComboRow(title=label, subtitle=subtitle or "",
                                               model=Gtk.StringList.new(labels)))
        syncing = False

        def refresh(*_args):
            nonlocal syncing
            syncing = True
            current = getter(key)
            row.set_selected(values.index(current) if current in values else Gtk.INVALID_LIST_POSITION)
            row.set_sensitive(settings.is_writable(key))
            syncing = False

        def change(*_args):
            index = row.get_selected()
            if not syncing and index < len(values) and getter(key) != values[index]:
                if not settings.is_writable(key) or not setter(key, values[index]):
                    refresh()

        row.connect("notify::selected", change)
        settings.connect(f"changed::{key}", refresh)
        settings.connect(f"writable-changed::{key}", refresh)
        refresh()
        return row

    def setting_enum(self, group, key, label, settings, choices, *, subtitle=None):
        if not has_key(settings, key):
            return None
        return self._choice(group, key, label, settings, choices,
                            settings.get_string, settings.set_string, subtitle)

    def setting_boolean(self, group, key, label, settings, choices, *, subtitle=None):
        if not has_key(settings, key):
            return None
        return self._choice(group, key, label, settings, choices,
                            settings.get_boolean, settings.set_boolean, subtitle)

    def setting_int(self, group, key, label, settings, *, lower, upper, step=1, subtitle=None):
        return self._number(group, key, label, settings, lower, upper, step, subtitle, integer=True)

    def setting_scale(self, group, key, label, settings, *, lower, upper, step=0.1, subtitle=None):
        return self._number(group, key, label, settings, lower, upper, step, subtitle, integer=False)

    def _number(self, group, key, label, settings, lower, upper, step, subtitle, *, integer):
        if not has_key(settings, key):
            return None
        initial = settings.get_value(key)
        range_type, bounds = settings.props.settings_schema.get_key(key).get_range().unpack()
        if range_type == "range":
            schema_lower, schema_upper = bounds
            lower = min(schema_upper, max(schema_lower, lower))
            upper = max(lower, min(schema_upper, upper))
        adjustment = Gtk.Adjustment(lower=lower, upper=upper, step_increment=step, page_increment=step * 5)
        if integer:
            row = Adw.SpinRow(title=label, subtitle=subtitle or "", adjustment=adjustment)
        else:
            row = Adw.ActionRow(title=label, subtitle=subtitle or "")
            scale = Gtk.Scale(orientation=Gtk.Orientation.HORIZONTAL, adjustment=adjustment,
                              width_request=110, hexpand=True, valign=Gtk.Align.CENTER)
            scale.update_property([Gtk.AccessibleProperty.LABEL], [label])
            row.add_suffix(scale)
        self._add(group, key, row)
        syncing = False

        def refresh(*_args):
            nonlocal syncing
            syncing = True
            value = settings.get_value(key).unpack()
            # Preserve values set by another client even when outside our suggested range.
            adjustment.set_lower(min(lower, value))
            adjustment.set_upper(max(upper, value))
            adjustment.set_value(value)
            row.set_sensitive(settings.is_writable(key))
            syncing = False

        def change(*_args):
            if syncing:
                return
            value = adjustment.get_value()
            candidate = GLib.Variant(initial.get_type_string(), round(value) if integer else value)
            if candidate != settings.get_value(key):
                if not settings.is_writable(key) or not settings.set_value(key, candidate):
                    refresh()

        adjustment.connect("value-changed", change)
        settings.connect(f"changed::{key}", refresh)
        settings.connect(f"writable-changed::{key}", refresh)
        refresh()
        return row
