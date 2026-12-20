"""Bento navigation groups for GTK4 applications."""

from gi.repository import Adw, Gtk, Pango


def list_icon(icon_name):
    """A symbolic icon on the shared Bento list badge."""
    badge = Gtk.CenterBox(valign=Gtk.Align.CENTER)
    badge.add_css_class("bocchi-list-icon")
    icon = Gtk.Image.new_from_icon_name(icon_name)
    icon.set_pixel_size(16)
    badge.set_center_widget(icon)
    return badge


class BentoPreferencesGroup(Adw.PreferencesGroup):
    """A Bento card that keeps Libadwaita's native preference row controls."""

    def __init__(self, title="", description=""):
        super().__init__(title=title, description=description)
        for css_class in ("bocchi-card", "bocchi-list-group", "bocchi-preferences"):
            self.add_css_class(css_class)


class GroupedList(Gtk.Box):
    """Lay out columns of groups and stack them when space runs out."""

    def __init__(self):
        super().__init__(orientation=Gtk.Orientation.VERTICAL, hexpand=True)
        wrap_box = getattr(Adw, "WrapBox", None)
        self._layout = (
            wrap_box(child_spacing=10, line_spacing=10, justify=Adw.JustifyMode.FILL,
                     justify_last_line=True, wrap_policy=Adw.WrapPolicy.MINIMUM)
            if wrap_box is not None else Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=10)
        )
        self.append(self._layout)

    def add_column(self, *groups):
        column = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=10, width_request=235)
        for group in groups:
            column.append(group)
        self._layout.append(column)


class ListGroup(Gtk.Box):
    """A named Bento surface whose rows lead to another view or action."""

    def __init__(self, title):
        super().__init__(orientation=Gtk.Orientation.VERTICAL, spacing=2, hexpand=True,
                         accessible_role=Gtk.AccessibleRole.GROUP)
        self.add_css_class("bocchi-card")
        self.add_css_class("bocchi-list-group")
        self.update_property([Gtk.AccessibleProperty.LABEL], [title])
        heading = Gtk.Label(label=title, xalign=0, wrap=True, wrap_mode=Pango.WrapMode.WORD_CHAR,
                            accessible_role=Gtk.AccessibleRole.HEADING)
        heading.add_css_class("bocchi-list-heading")
        self.append(heading)

    def add_destination(self, title, subtitle, icon_name, activate):
        button = Gtk.Button(hexpand=True)
        button.add_css_class("bocchi-list-row")
        button.update_property(
            [Gtk.AccessibleProperty.LABEL, Gtk.AccessibleProperty.DESCRIPTION], [title, subtitle or ""],
        )
        button.connect("clicked", lambda *_args: activate())

        row = Gtk.Box(spacing=9)
        row.append(list_icon(icon_name))

        copy = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=2, hexpand=True, valign=Gtk.Align.CENTER)
        label = Gtk.Label(label=title, xalign=0, wrap=True, wrap_mode=Pango.WrapMode.WORD_CHAR)
        label.add_css_class("bocchi-list-title")
        copy.append(label)
        if subtitle:
            description = Gtk.Label(label=subtitle, xalign=0, wrap=True, wrap_mode=Pango.WrapMode.WORD_CHAR)
            description.add_css_class("bocchi-list-subtitle")
            copy.append(description)
        row.append(copy)

        arrow = Gtk.Image.new_from_icon_name("go-next-symbolic")
        arrow.set_pixel_size(14)
        arrow.add_css_class("bocchi-list-arrow")
        row.append(arrow)
        button.set_child(row)
        self.append(button)
        return button
