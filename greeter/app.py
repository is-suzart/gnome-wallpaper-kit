"""Bocchi Greeter — GTK 4 + Cairo native Bocchi Halo login experience."""

from __future__ import annotations

import datetime
import threading
import time

import gi

gi.require_version("Gtk", "4.0")
gi.require_version("Adw", "1")
from gi.repository import Adw, Gdk, Gio, GLib, Gtk

from greetd_client import AuthResult, DemoAuthClient, GreetdClient, trigger_power_action
from halo_widgets import BackdropCanvasWidget, HaloAvatarWidget, PasswordOrbsWidget
from theme_state import (
    MONTHS_PT,
    WEEKDAYS_PT,
    GreeterState,
    contrast_on_hex,
    hex_to_rgba_css,
    load_greeter_state,
)


def _try_enable_layer_shell(win: Gtk.Window) -> bool:
    """Attach window to Wayland layer-shell overlay when running under greetd + cage/niri."""
    try:
        gi.require_version("Gtk4LayerShell", "1.0")
        from gi.repository import Gtk4LayerShell as LayerShell  # type: ignore

        if not LayerShell.is_supported():
            return False
        LayerShell.init_for_window(win)
        LayerShell.set_layer(win, LayerShell.Layer.OVERLAY)
        LayerShell.set_keyboard_mode(win, LayerShell.KeyboardMode.EXCLUSIVE)
        LayerShell.set_exclusive_zone(win, -1)
        for edge in (
            LayerShell.Edge.TOP,
            LayerShell.Edge.BOTTOM,
            LayerShell.Edge.LEFT,
            LayerShell.Edge.RIGHT,
        ):
            LayerShell.set_anchor(win, edge, True)
        return True
    except Exception:
        return False


def _build_css(state: GreeterState, *, transparent_bg: bool = False) -> str:
    pal = state.palette
    accent = pal["accent"]
    secondary = pal["secondary"]
    fg = pal["fg"]
    muted = pal["muted"]
    on_accent = contrast_on_hex(accent)

    if state.surface_mode == "solid":
        card_bg_css = f"background-color: {hex_to_rgba_css(pal['surface'], 0.96)};"
    elif state.surface_mode == "oled":
        card_bg_css = f"background-color: {hex_to_rgba_css(pal['deep'], 0.86 if transparent_bg else 0.82)};"
    else:
        a1 = 0.78 if transparent_bg else 0.62
        a2 = 0.86 if transparent_bg else 0.72
        card_bg_css = (
            f"background-image: linear-gradient(155deg, "
            f"{hex_to_rgba_css(pal['surface'], a1)}, "
            f"{hex_to_rgba_css(pal['deep'], a2)});"
        )

    pill_bg = hex_to_rgba_css(pal["deep"], 0.60)
    card_border = hex_to_rgba_css(accent, 0.42)
    pill_border = hex_to_rgba_css(fg, 0.18)
    pw_bg = "rgba(6, 6, 10, 0.42)"
    pw_border = hex_to_rgba_css(accent, 0.36)
    accent_glow = hex_to_rgba_css(accent, 0.48)

    return f"""
window.bocchi-greeter-win {{
    background-color: transparent;
}}

.bg-stage-fade {{
    opacity: 1.0;
    transition: opacity 140ms ease-out;
}}

.bg-stage-fade.unlocking {{
    opacity: 0.0;
}}

.bg-clock-giant {{
    font-size: 92px;
    font-weight: 200;
    letter-spacing: -4px;
    color: {fg};
    text-shadow: 0 12px 42px rgba(0, 0, 0, 0.55);
}}

.bg-clock-curtain {{
    font-size: 104px;
    font-weight: 200;
    letter-spacing: -4px;
    color: {fg};
    text-shadow: 0 12px 46px rgba(0, 0, 0, 0.58);
}}

.bg-eyebrow {{
    font-size: 11.5px;
    font-weight: 700;
    letter-spacing: 2.8px;
    color: {hex_to_rgba_css(fg, 0.84)};
    text-shadow: 0 2px 12px rgba(0, 0, 0, 0.65);
}}

.bg-eyebrow-accent {{
    color: {accent};
}}

.bg-meta-line {{
    font-size: 12.5px;
    font-weight: 600;
    letter-spacing: 1.6px;
    color: {hex_to_rgba_css(fg, 0.85)};
    text-shadow: 0 2px 14px rgba(0, 0, 0, 0.68);
}}

.bg-curtain-line {{
    min-width: 64px;
    min-height: 1px;
    background-image: linear-gradient(90deg, transparent, {accent}, transparent);
}}

.bg-curtain-hint {{
    font-size: 11.5px;
    font-weight: 600;
    letter-spacing: 2.2px;
    color: {hex_to_rgba_css(fg, 0.82)};
    text-shadow: 0 2px 12px rgba(0, 0, 0, 0.72);
}}

button.bg-pill-btn {{
    background-image: none;
    background-color: {pill_bg};
    border: 1px solid {pill_border};
    border-radius: 999px;
    padding: 6px 14px;
    color: {fg};
    font-size: 12px;
    font-weight: 600;
    box-shadow: none;
    transition: all 160ms ease;
}}

button.bg-pill-btn:hover {{
    background-color: {hex_to_rgba_css(accent, 0.24)};
    border-color: {hex_to_rgba_css(accent, 0.58)};
}}

button.bg-close-btn {{
    background-image: none;
    background-color: {pill_bg};
    border: 1px solid {pill_border};
    border-radius: 999px;
    min-width: 30px;
    min-height: 30px;
    padding: 0;
    color: {fg};
    font-size: 12px;
    font-weight: 700;
    box-shadow: none;
}}

button.bg-close-btn:hover {{
    background-color: rgba(255, 118, 138, 0.28);
    border-color: rgba(255, 118, 138, 0.65);
}}

.bg-halo-card {{
    {card_bg_css}
    border: 1px solid {card_border};
    border-radius: 28px;
    padding: 26px 24px 20px 24px;
    box-shadow: 0 24px 64px rgba(0, 0, 0, 0.52), inset 0 1px 0 {hex_to_rgba_css("#ffffff", 0.22)};
    min-width: 326px;
    transition: border-color 200ms ease, box-shadow 200ms ease;
}}

.bg-halo-card.auth-error {{
    border-color: rgba(255, 118, 138, 0.88);
    box-shadow: 0 24px 64px rgba(0, 0, 0, 0.55), 0 0 24px rgba(255, 118, 138, 0.28);
}}

.bg-specular-line {{
    min-height: 1px;
    margin-bottom: 6px;
    background-image: linear-gradient(90deg, transparent, rgba(255, 255, 255, 0.52), {accent}, {secondary}, transparent);
}}

.bg-user-name {{
    font-size: 20px;
    font-weight: 700;
    color: {fg};
}}

.bg-user-sub {{
    font-size: 11px;
    font-weight: 600;
    letter-spacing: 1.8px;
    color: {hex_to_rgba_css(muted, 0.76)};
}}

.bg-pw-box {{
    background-color: {pw_bg};
    border: 1px solid {pw_border};
    border-radius: 16px;
    padding: 7px 8px 7px 14px;
    transition: border-color 160ms ease, box-shadow 160ms ease;
}}

.bg-pw-box:hover {{
    border-color: {hex_to_rgba_css(accent, 0.62)};
}}

button.bg-submit-btn {{
    background-image: linear-gradient(135deg, {accent}, {secondary});
    background-color: {accent};
    color: {on_accent};
    border: none;
    border-radius: 12px;
    min-width: 36px;
    min-height: 36px;
    padding: 0;
    font-size: 16px;
    font-weight: 800;
    box-shadow: 0 0 18px {accent_glow};
    transition: all 150ms ease;
}}

button.bg-submit-btn:hover {{
    opacity: 0.90;
    box-shadow: 0 0 24px {accent_glow};
}}

.bg-status-err {{
    color: #ff8fa3;
    font-size: 12px;
    font-weight: 600;
}}

.bg-status-ok {{
    color: {accent};
    font-size: 12px;
    font-weight: 600;
}}

.bg-caps-pill {{
    background-color: {hex_to_rgba_css(accent, 0.20)};
    color: {accent};
    border: 1px solid {hex_to_rgba_css(accent, 0.42)};
    border-radius: 8px;
    padding: 2px 8px;
    font-size: 11px;
    font-weight: 700;
}}

.bg-power-divider {{
    min-height: 1px;
    background-color: {hex_to_rgba_css(fg, 0.10)};
    margin-top: 6px;
    margin-bottom: 2px;
}}

button.bg-power-btn {{
    background-image: none;
    background-color: transparent;
    border: 1px solid transparent;
    box-shadow: none;
    color: {hex_to_rgba_css(fg, 0.78)};
    font-size: 12px;
    font-weight: 600;
    padding: 5px 10px;
    border-radius: 10px;
    transition: all 140ms ease;
}}

button.bg-power-btn:hover {{
    background-color: {hex_to_rgba_css(fg, 0.10)};
    border-color: {hex_to_rgba_css(fg, 0.14)};
    color: {fg};
}}

.bg-demo-banner {{
    background-color: {pill_bg};
    border: 1px solid {hex_to_rgba_css(accent, 0.35)};
    border-radius: 999px;
    padding: 4px 12px;
    font-size: 11.5px;
    font-weight: 600;
    color: {fg};
}}
"""


class BocchiHaloWindow(Adw.ApplicationWindow):
    def __init__(
        self,
        app: Adw.Application,
        state: GreeterState,
        *,
        demo: bool = True,
        fullscreen: bool = False,
        transparent_bg: bool = False,
        start_curtain: bool = False,
    ):
        super().__init__(application=app, title="Bocchi Greeter · Halo")
        self.add_css_class("bocchi-greeter-win")

        self._state = state
        self._demo = demo
        self._transparent_bg = transparent_bg
        self._auth = DemoAuthClient() if demo else GreetdClient()
        self._password = ""
        self._session_idx = 0
        self._authenticating = False
        self._curtain = start_curtain
        self._clock_timer_id = 0
        self._clear_err_id = 0

        self._apply_css()

        is_layer = False if demo else _try_enable_layer_shell(self)
        if not is_layer:
            self.set_default_size(1280, 720)
            if fullscreen:
                self.fullscreen()

        self._build_ui()
        self._bind_input()
        self._update_clock()
        self._clock_timer_id = GLib.timeout_add_seconds(5, self._on_clock_tick)
        self._set_curtain(self._curtain, animate=False)

    def _apply_css(self) -> None:
        provider = Gtk.CssProvider()
        provider.load_from_string(_build_css(self._state, transparent_bg=self._transparent_bg))
        Gtk.StyleContext.add_provider_for_display(
            Gdk.Display.get_default(),
            provider,
            Gtk.STYLE_PROVIDER_PRIORITY_USER + 10,
        )

    def _build_ui(self) -> None:
        self._overlay = Gtk.Overlay()
        self.set_content(self._overlay)

        # Base backdrop (active wallpaper + 60fps embers + editorial scrim + cursor glow)
        self._backdrop = BackdropCanvasWidget(
            self._state.wallpaper_path,
            self._state.palette,
            transparent_bg=self._transparent_bg,
        )
        self._overlay.set_child(self._backdrop)

        # Main Stack: Curtain (cena limpa) <-> Login (Bocchi Halo)
        self._stack = Gtk.Stack()
        self._stack.add_css_class("bg-stage-fade")
        self._stack.set_transition_type(Gtk.StackTransitionType.CROSSFADE)
        self._stack.set_transition_duration(320)
        self._stack.set_hexpand(True)
        self._stack.set_vexpand(True)
        self._overlay.add_overlay(self._stack)

        self._stack.add_named(self._build_curtain_page(), "curtain")
        self._stack.add_named(self._build_halo_page(), "login")
        self._backdrop.set_glass_rects_provider(self._collect_glass_rects)

        # Subtle demo badge + close button at top-right ONLY in --demo mode
        if self._demo:
            demo_box = Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL, spacing=8)
            demo_box.set_halign(Gtk.Align.END)
            demo_box.set_valign(Gtk.Align.START)
            demo_box.set_margin_top(16)
            demo_box.set_margin_end(18)

            badge = Gtk.Label(label="MODO DEMO · digite 'erro' para testar falha · Ctrl+Q sai")
            badge.add_css_class("bg-demo-banner")
            demo_box.append(badge)

            close_btn = Gtk.Button(label="✕")
            close_btn.add_css_class("bg-close-btn")
            close_btn.set_tooltip_text("Fechar preview do Bocchi Greeter")
            close_btn.connect("clicked", lambda *_: self.close())
            demo_box.append(close_btn)

            self._overlay.add_overlay(demo_box)

    def _collect_glass_rects(self) -> list[tuple[float, float, float, float, float]]:
        rects: list[tuple[float, float, float, float, float]] = []
        if hasattr(self, "_halo_card"):
            ok, bounds = self._halo_card.compute_bounds(self._overlay)
            if ok:
                rects.append((
                    bounds.get_x(),
                    bounds.get_y(),
                    bounds.get_width(),
                    bounds.get_height(),
                    28.0,
                ))
        return rects

    def _build_curtain_page(self) -> Gtk.Widget:
        box = Gtk.Box(orientation=Gtk.Orientation.VERTICAL)
        box.set_margin_top(34)
        box.set_margin_bottom(44)
        box.set_margin_start(48)
        box.set_margin_end(48)
        box.set_hexpand(True)
        box.set_vexpand(True)

        top = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=6)
        top.set_halign(Gtk.Align.CENTER)
        self._curtain_meta = Gtk.Label()
        self._curtain_meta.add_css_class("bg-eyebrow")
        self._curtain_clock = Gtk.Label(label="00:00")
        self._curtain_clock.add_css_class("bg-clock-curtain")
        top.append(self._curtain_meta)
        top.append(self._curtain_clock)
        box.append(top)

        spacer = Gtk.Box()
        spacer.set_vexpand(True)
        box.append(spacer)

        bottom = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=10)
        bottom.set_halign(Gtk.Align.CENTER)
        line = Gtk.Box()
        line.add_css_class("bg-curtain-line")
        line.set_halign(Gtk.Align.CENTER)
        hint = Gtk.Label(label="DIGITE OU CLIQUE PARA DESPERTAR")
        hint.add_css_class("bg-curtain-hint")
        bottom.append(line)
        bottom.append(hint)
        box.append(bottom)

        click = Gtk.GestureClick()
        click.connect("released", lambda *_: self._set_curtain(False))
        box.add_controller(click)
        return box

    def _build_halo_page(self) -> Gtk.Widget:
        root = Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL, spacing=36)
        root.set_margin_top(44)
        root.set_margin_bottom(40)
        root.set_margin_start(56)
        root.set_margin_end(56)
        root.set_hexpand(True)
        root.set_vexpand(True)

        # LEFT COLUMN: Monumental editorial clock directly over the wallpaper (NO BOX!)
        left = Gtk.Box(orientation=Gtk.Orientation.VERTICAL)
        left.set_hexpand(True)
        left.set_vexpand(True)

        eyebrow_row = Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL, spacing=8)
        eyebrow_row.set_halign(Gtk.Align.START)
        eyebrow_a = Gtk.Label(label="BOCCHI OS · WAYLAND")
        eyebrow_a.add_css_class("bg-eyebrow")
        eyebrow_sep = Gtk.Label(label="/")
        eyebrow_sep.add_css_class("bg-eyebrow")
        eyebrow_b = Gtk.Label(label="60 FPS GPU")
        eyebrow_b.add_css_class("bg-eyebrow")
        eyebrow_b.add_css_class("bg-eyebrow-accent")
        eyebrow_row.append(eyebrow_a)
        eyebrow_row.append(eyebrow_sep)
        eyebrow_row.append(eyebrow_b)
        left.append(eyebrow_row)

        mid_spacer_top = Gtk.Box()
        mid_spacer_top.set_vexpand(True)
        left.append(mid_spacer_top)

        clock_block = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=8)
        clock_block.set_halign(Gtk.Align.START)
        self._login_clock = Gtk.Label(label="00:00")
        self._login_clock.set_halign(Gtk.Align.START)
        self._login_clock.add_css_class("bg-clock-giant")
        self._login_meta = Gtk.Label()
        self._login_meta.set_halign(Gtk.Align.START)
        self._login_meta.add_css_class("bg-meta-line")
        clock_block.append(self._login_clock)
        clock_block.append(self._login_meta)
        left.append(clock_block)

        mid_spacer_bot = Gtk.Box()
        mid_spacer_bot.set_vexpand(True)
        left.append(mid_spacer_bot)

        # Bottom-left pills: Session switcher + Clean scene toggle
        bottom_pills = Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL, spacing=10)
        bottom_pills.set_halign(Gtk.Align.START)

        self._session_btn = Gtk.Button()
        self._session_btn.add_css_class("bg-pill-btn")
        self._session_btn.connect("clicked", lambda *_: self._cycle_session())
        self._sync_session_label()
        bottom_pills.append(self._session_btn)

        curtain_btn = Gtk.Button(label="Ver cena limpa")
        curtain_btn.add_css_class("bg-pill-btn")
        curtain_btn.connect("clicked", lambda *_: self._set_curtain(True))
        bottom_pills.append(curtain_btn)
        left.append(bottom_pills)

        root.append(left)

        # RIGHT COLUMN: Machined Holographic Halo Module
        right_wrap = Gtk.Box(orientation=Gtk.Orientation.VERTICAL)
        right_wrap.set_valign(Gtk.Align.CENTER)
        right_wrap.set_halign(Gtk.Align.END)

        self._halo_card = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=14)
        self._halo_card.add_css_class("bg-halo-card")
        self._halo_card.set_halign(Gtk.Align.CENTER)

        spec_line = Gtk.Box()
        spec_line.add_css_class("bg-specular-line")
        self._halo_card.append(spec_line)

        self._halo_avatar = HaloAvatarWidget(self._state.avatar_path, self._state.palette, size=128)
        self._halo_card.append(self._halo_avatar)

        id_box = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=3)
        id_box.set_halign(Gtk.Align.CENTER)
        name_lbl = Gtk.Label(label=self._state.display_name)
        name_lbl.add_css_class("bg-user-name")
        sub_lbl = Gtk.Label(label=f"{self._state.username.upper()} · PRONTO")
        sub_lbl.add_css_class("bg-user-sub")
        id_box.append(name_lbl)
        id_box.append(sub_lbl)
        self._halo_card.append(id_box)

        # Live Orbs Password Container
        pw_row = Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL, spacing=8)
        pw_row.add_css_class("bg-pw-box")
        pw_row.set_hexpand(True)
        self._orbs = PasswordOrbsWidget(self._state.palette)
        pw_row.append(self._orbs)

        self._submit_btn = Gtk.Button(label="→")
        self._submit_btn.add_css_class("bg-submit-btn")
        self._submit_btn.set_can_focus(False)
        self._submit_btn.connect("clicked", lambda *_: self._submit_password())
        pw_row.append(self._submit_btn)
        self._halo_card.append(pw_row)

        # Status / Caps Lock feedback row
        feedback_row = Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL, spacing=8)
        feedback_row.set_halign(Gtk.Align.CENTER)
        self._status_lbl = Gtk.Label(label="")
        self._status_lbl.set_visible(False)
        self._caps_lbl = Gtk.Label(label="CAPS LOCK")
        self._caps_lbl.add_css_class("bg-caps-pill")
        self._caps_lbl.set_visible(False)
        feedback_row.append(self._status_lbl)
        feedback_row.append(self._caps_lbl)
        self._halo_card.append(feedback_row)

        # Machined bottom power bar
        pdiv = Gtk.Box()
        pdiv.add_css_class("bg-power-divider")
        self._halo_card.append(pdiv)

        power_row = Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL, spacing=6)
        power_row.set_halign(Gtk.Align.CENTER)
        for key, label in (("suspend", "Suspender"), ("reboot", "Reiniciar"), ("poweroff", "Desligar")):
            btn = Gtk.Button(label=label)
            btn.add_css_class("bg-power-btn")
            btn.set_can_focus(False)
            btn.connect("clicked", lambda _b, act=key: self._run_power(act))
            power_row.append(btn)
        self._halo_card.append(power_row)

        right_wrap.append(self._halo_card)
        root.append(right_wrap)
        return root

    def _bind_input(self) -> None:
        motion = Gtk.EventControllerMotion()
        motion.connect("motion", lambda _c, x, y: self._backdrop.set_cursor(x, y))
        motion.connect("leave", lambda _c: self._backdrop.set_cursor(-1.0, -1.0))
        self.add_controller(motion)

        key_ctrl = Gtk.EventControllerKey()
        key_ctrl.set_propagation_phase(Gtk.PropagationPhase.CAPTURE)
        key_ctrl.connect("key-pressed", self._on_key_pressed)
        self.add_controller(key_ctrl)

    def _sync_caps_lock(self) -> None:
        try:
            seat = Gdk.Display.get_default().get_default_seat()
            kbd = seat.get_keyboard() if seat else None
            if kbd:
                self._caps_lbl.set_visible(bool(kbd.get_caps_lock_state()))
        except Exception:
            pass

    def _on_key_pressed(self, _ctrl, keyval: int, _keycode: int, state: Gdk.ModifierType) -> bool:
        self._sync_caps_lock()

        # Ctrl+Q exits cleanly in demo mode
        if self._demo and (state & Gdk.ModifierType.CONTROL_MASK) and keyval in (Gdk.KEY_q, Gdk.KEY_Q):
            self.close()
            return True

        if keyval == Gdk.KEY_Escape:
            if not self._curtain:
                self._clear_password()
                self._set_curtain(True)
            elif self._demo:
                self.close()
            return True

        if keyval in (Gdk.KEY_Return, Gdk.KEY_KP_Enter):
            if self._curtain:
                self._set_curtain(False)
            else:
                self._submit_password()
            return True

        if keyval == Gdk.KEY_BackSpace:
            if not self._curtain and self._password and not self._authenticating:
                self._password = self._password[:-1]
                self._orbs.pop_orb()
            return True

        if state & (Gdk.ModifierType.CONTROL_MASK | Gdk.ModifierType.ALT_MASK | Gdk.ModifierType.SUPER_MASK):
            return False

        uni = Gdk.keyval_to_unicode(keyval)
        if uni >= 32:
            ch = chr(uni)
            if self._curtain:
                self._set_curtain(False)
            if not self._authenticating:
                self._clear_status()
                self._password += ch
                self._orbs.push_orb()
                self._halo_avatar.trigger_flare(unlock=False)
            return True

        return False

    def _set_curtain(self, curtain: bool, animate: bool = True) -> None:
        self._curtain = curtain
        self._backdrop.set_curtain(curtain)
        if not animate:
            old_dur = self._stack.get_transition_duration()
            self._stack.set_transition_duration(0)
            self._stack.set_visible_child_name("curtain" if curtain else "login")
            self._stack.set_transition_duration(old_dur)
        else:
            self._stack.set_visible_child_name("curtain" if curtain else "login")

    def _sync_session_label(self) -> None:
        sess = self._state.sessions[self._session_idx]
        self._session_btn.set_label(f"Sessão: {sess.name}")

    def _cycle_session(self) -> None:
        self._session_idx = (self._session_idx + 1) % len(self._state.sessions)
        self._sync_session_label()

    def _clear_password(self) -> None:
        self._password = ""
        self._orbs.clear()

    def _clear_status(self) -> None:
        if self._clear_err_id:
            GLib.source_remove(self._clear_err_id)
            self._clear_err_id = 0
        self._status_lbl.set_visible(False)
        self._halo_card.remove_css_class("auth-error")

    def _show_status(self, text: str, is_error: bool = False, auto_clear_ms: int = 2400) -> None:
        self._clear_status()
        self._status_lbl.set_label(text)
        self._status_lbl.remove_css_class("bg-status-err")
        self._status_lbl.remove_css_class("bg-status-ok")
        self._status_lbl.add_css_class("bg-status-err" if is_error else "bg-status-ok")
        self._status_lbl.set_visible(True)
        if is_error:
            self._halo_card.add_css_class("auth-error")
        if auto_clear_ms > 0:
            self._clear_err_id = GLib.timeout_add(auto_clear_ms, self._on_clear_status_timer)

    def _on_clear_status_timer(self) -> bool:
        self._clear_err_id = 0
        self._clear_status()
        return False

    def _submit_password(self) -> None:
        if self._authenticating:
            return
        pw = self._password
        if not pw:
            self._halo_avatar.trigger_error()
            self._show_status("Digite sua senha para entrar", is_error=True)
            return

        self._authenticating = True
        self._submit_btn.set_sensitive(False)
        self._show_status("Verificando...", is_error=False, auto_clear_ms=0)
        sess = self._state.sessions[self._session_idx]

        def worker() -> None:
            if self._demo:
                time.sleep(0.28)
            res = self._auth.authenticate_and_start(
                self._state.username,
                pw,
                sess.command,
                session_kind=sess.kind,
                desktop_names=sess.desktop_names,
                session_id=sess.session_id,
            )
            GLib.idle_add(self._on_auth_done, res)

        threading.Thread(target=worker, daemon=True).start()

    def _on_auth_done(self, res: AuthResult) -> bool:
        self._authenticating = False
        self._submit_btn.set_sensitive(True)
        if res.ok:
            self._halo_avatar.trigger_flare(unlock=True)
            self._show_status(
                f"{res.message} · iniciando {self._state.sessions[self._session_idx].name}",
                is_error=False,
                auto_clear_ms=0,
            )
            if self._demo:
                GLib.timeout_add(1100, self._reset_after_demo_login)
            else:
                self._stack.add_css_class("unlocking")
                GLib.timeout_add(160, lambda: (self.get_application().quit(), False)[1])
        else:
            self._clear_password()
            self._halo_avatar.trigger_error()
            self._show_status(res.message or "Senha incorreta", is_error=True)
        return False

    def _reset_after_demo_login(self) -> bool:
        self._clear_password()
        self._clear_status()
        return False

    def _run_power(self, action: str) -> None:
        ok, msg = trigger_power_action(action, demo=self._demo)
        self._show_status(msg, is_error=not ok)

    def _update_clock(self) -> None:
        now = datetime.datetime.now()
        t_str = f"{now.hour:02d}:{now.minute:02d}"
        wd = WEEKDAYS_PT[now.weekday()]
        mon = MONTHS_PT[now.month]
        date_str = f"{wd}, {now.day} de {mon}".upper()
        meta = f"{date_str}  ✦  {self._state.weather_text.upper()}" if self._state.weather_text else date_str

        self._curtain_clock.set_label(t_str)
        self._curtain_meta.set_label(meta)
        self._login_clock.set_label(t_str)
        self._login_meta.set_label(meta)

    def _on_clock_tick(self) -> bool:
        self._update_clock()
        return True

    def do_close_request(self) -> bool:
        if self._clock_timer_id:
            GLib.source_remove(self._clock_timer_id)
            self._clock_timer_id = 0
        if self._clear_err_id:
            GLib.source_remove(self._clear_err_id)
            self._clear_err_id = 0
        return False


class BocchiGreeterApp(Adw.Application):
    def __init__(
        self,
        *,
        demo: bool = True,
        fullscreen: bool = False,
        transparent_bg: bool = False,
        start_curtain: bool = False,
        user: str | None = None,
    ):
        super().__init__(
            application_id="com.bocchi.Greeter",
            flags=Gio.ApplicationFlags.NON_UNIQUE,
        )
        self._demo = demo
        self._fullscreen = fullscreen
        self._transparent_bg = transparent_bg
        self._start_curtain = start_curtain
        self._user = user

    def do_activate(self) -> None:
        Adw.StyleManager.get_default().set_color_scheme(Adw.ColorScheme.FORCE_DARK)
        state = load_greeter_state(self._user)
        win = BocchiHaloWindow(
            self,
            state,
            demo=self._demo,
            fullscreen=self._fullscreen,
            transparent_bg=self._transparent_bg,
            start_curtain=self._start_curtain,
        )
        win.present()
