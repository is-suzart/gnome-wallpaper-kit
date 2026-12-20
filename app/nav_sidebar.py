"""Sidebar navigation of Bocchi Tweaks, with a selector for narrow windows.

The sidebar replaces the horizontal tabs and keeps the groups and labels of the
navigation proposal. In a narrow window the same groups and labels are offered by
a selector, using `Adw.OverlaySplitView` and `Adw.Breakpoint` when available and
falling back to a plain box with a width check otherwise.
"""

from gi.repository import Adw, Gtk

from nav_routes import NAV_FOOTER, NAV_GROUPS, ROUTES

NARROW_WIDTH = 760


def _button(key, on_click):
    label, icon_name = ROUTES[key]
    btn = Gtk.Button()
    btn.add_css_class("bocchi-nav-btn")
    row = Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL, spacing=8,
                  halign=Gtk.Align.START, valign=Gtk.Align.CENTER)
    icon = Gtk.Image.new_from_icon_name(icon_name)
    icon.set_pixel_size(16)
    row.append(icon)
    row.append(Gtk.Label(label=label, xalign=0))
    btn.set_child(row)
    btn.connect("clicked", lambda _b, k=key: on_click(k))
    return btn


def _group_label(text):
    label = Gtk.Label(label=text, xalign=0)
    label.add_css_class("bocchi-sub")
    return label


class NavContainer:
    """Owns the sidebar, the narrow selector and the collapsed state."""

    def __init__(self, window, content):
        self.window = window
        self._buttons = {}
        self._selector_buttons = {}
        self.sidebar = self._build_sidebar()
        self.selector = self._build_selector()
        header = getattr(window, "header", None)
        if header is not None:
            header.pack_start(self.selector)
        split_view = getattr(Adw, "OverlaySplitView", None)
        if split_view is not None:
            self.view = split_view()
            self.view.set_sidebar(self.sidebar)
            self.view.set_content(content)
            self._split = True
        else:
            self.view = Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL)
            self.view.append(self.sidebar)
            self.view.append(content)
            self._split = False
        self.widget = self.view
        self._breakpoint = None
        if self._split and hasattr(Adw, "Breakpoint"):
            self.view.set_collapsed(False)
            condition = Adw.BreakpointCondition.parse(f"max-width: {NARROW_WIDTH}px")
            self._breakpoint = Adw.Breakpoint.new(condition)
            self._breakpoint.add_setter(self.view, "collapsed", True)
            self.view.connect("notify::collapsed", lambda *_: self.update())
            window.add_breakpoint(self._breakpoint)
        else:
            self.view.add_tick_callback(self._check_width)
        self.update()

    # ------------------------------------------------------------------ build
    def _build_sidebar(self):
        box = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=4)
        box.add_css_class("bocchi-nav-sidebar")
        box.set_size_request(210, -1)
        for key in ("home", "colors"):
            btn = _button(key, self.window._select_tab)
            self._buttons[key] = btn
            box.append(btn)
        for group, keys in NAV_GROUPS:
            box.append(_group_label(group))
            for key in keys:
                btn = _button(key, self.window._select_tab)
                self._buttons[key] = btn
                box.append(btn)
        spacer = Gtk.Box(vexpand=True)
        box.append(spacer)
        for key in NAV_FOOTER:
            btn = _button(key, self.window._select_tab)
            self._buttons[key] = btn
            box.append(btn)
        return Gtk.ScrolledWindow(child=box, hscrollbar_policy=Gtk.PolicyType.NEVER)

    def _build_selector(self):
        button = Gtk.MenuButton(valign=Gtk.Align.CENTER)
        button.add_css_class("bocchi-pill-tonal")
        button.set_tooltip_text("Escolher página")
        row = Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL, spacing=6,
                      halign=Gtk.Align.CENTER, valign=Gtk.Align.CENTER)
        icon = Gtk.Image.new_from_icon_name("view-list-symbolic")
        icon.set_pixel_size(14)
        self._selector_label = Gtk.Label(label=ROUTES["home"][0])
        row.append(icon)
        row.append(self._selector_label)
        button.set_child(row)

        popover = Gtk.Popover()
        box = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=4)
        for group, keys in NAV_GROUPS:
            box.append(_group_label(group))
            for key in keys:
                btn = _button(key, self._on_selector_click)
                self._selector_buttons[key] = btn
                box.append(btn)
        box.append(_group_label("Meu perfil"))
        for key in NAV_FOOTER:
            btn = _button(key, self._on_selector_click)
            self._selector_buttons[key] = btn
            box.append(btn)
        for key in ("home", "colors"):
            btn = _button(key, self._on_selector_click)
            self._selector_buttons[key] = btn
            box.prepend(btn)
        popover.set_child(Gtk.ScrolledWindow(
            child=box, max_content_height=480, propagate_natural_height=True,
            hscrollbar_policy=Gtk.PolicyType.NEVER,
        ))
        button.set_popover(popover)
        button.set_visible(False)
        return button

    def _on_selector_click(self, key):
        self.selector.get_popover().popdown()
        self.window._select_tab(key)

    # ------------------------------------------------------------------ state
    def select(self, key):
        """Mark `key` as active in the sidebar and in the selector."""
        for buttons in (self._buttons, self._selector_buttons):
            for name, btn in buttons.items():
                if name == key:
                    btn.add_css_class("active")
                else:
                    btn.remove_css_class("active")
        if key in ROUTES:
            self._selector_label.set_label(ROUTES[key][0])

    def update(self):
        """Collapse to the selector when the window is narrow."""
        width = self.window.get_width() or self.window.get_default_size()[0]
        narrow = (self.view.get_collapsed() if self._breakpoint is not None
                  else width < NARROW_WIDTH)
        if self._split:
            if self._breakpoint is None:
                self.view.set_collapsed(narrow)
            self.view.set_show_sidebar(not narrow)
        else:
            self.sidebar.set_visible(not narrow)
        self.selector.set_visible(narrow)
        return narrow

    def _check_width(self, *_args):
        self.update()
        return True
