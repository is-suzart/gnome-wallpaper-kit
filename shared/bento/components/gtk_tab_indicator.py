"""GTK/Libadwaita adapter for the Island's sliding tab indicator."""

from gi.repository import Adw, Gtk

from bocchi_bento_motion import TAB_DURATION_MS


class TabIndicator:
    def __init__(self, tabs):
        self._layer = Gtk.Fixed(can_target=False)
        self._pill = Gtk.Box(can_target=False, can_focus=False, visible=False)
        self._pill.add_css_class("bocchi-tab-indicator")
        self._layer.put(self._pill, 0, 0)
        self.actor = Gtk.Overlay(child=self._layer)
        self.actor.add_overlay(tabs)
        self.actor.set_measure_overlay(tabs, True)
        self._rect = None
        self._animation = None

    def select(self, target, animate=True):
        if target is None or not target.get_mapped():
            return
        ok, rect = target.compute_bounds(self._layer)
        if not ok or rect.get_width() <= 0 or rect.get_height() <= 0:
            return
        end = (rect.get_x(), rect.get_y(), rect.get_width(), rect.get_height())
        if self._animation is not None:
            self._animation.pause()
            self._animation = None

        start = self._rect
        if not animate or start is None or not target.get_settings().get_property("gtk-enable-animations"):
            self._place(end)
            return

        def tick(progress):
            self._place(tuple(previous + (next_value - previous) * progress
                              for previous, next_value in zip(start, end)))

        self._animation = Adw.TimedAnimation.new(
            self._pill, 0.0, 1.0, TAB_DURATION_MS, Adw.CallbackAnimationTarget.new(tick)
        )
        self._animation.set_easing(Adw.Easing.EASE_OUT_CUBIC)
        self._animation.play()

    def _place(self, rect):
        x, y, width, height = rect
        self._rect = rect
        self._pill.set_size_request(max(1, round(width)), max(1, round(height)))
        self._layer.move(self._pill, x, y)
        self._pill.set_visible(True)
