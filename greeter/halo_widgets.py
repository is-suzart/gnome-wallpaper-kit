"""Native 60fps Cairo widgets for Bocchi Halo Greeter (rotating OKLCH halo, flare pulses, spring orbs)."""

from __future__ import annotations

import math
import random
import time
from pathlib import Path

import cairo
from gi.repository import Gdk, GdkPixbuf, Gtk

try:
    from PIL import Image, ImageFilter
except ImportError:
    Image = None
    ImageFilter = None

from theme_state import hex_to_rgb


def _rounded_rect_path(cr: cairo.Context, x: float, y: float, w: float, h: float, r: float) -> None:
    r = min(r, w * 0.5, h * 0.5)
    cr.new_sub_path()
    cr.arc(x + w - r, y + r, r, -math.pi * 0.5, 0.0)
    cr.arc(x + w - r, y + h - r, r, 0.0, math.pi * 0.5)
    cr.arc(x + r, y + h - r, r, math.pi * 0.5, math.pi)
    cr.arc(x + r, y + r, r, math.pi, math.pi * 1.5)
    cr.close_path()


def _build_blurred_surface(path: Path) -> cairo.ImageSurface | None:
    """Pre-compute a smooth Gaussian-blurred copy of the wallpaper for real frosted glass panels."""
    if Image is None or ImageFilter is None:
        return None
    try:
        with Image.open(path) as im:
            im = im.convert("RGBA")
            w, h = im.size
            target_w = 480
            target_h = max(1, int(round(h * (target_w / max(1, w)))))
            small = im.resize((target_w, target_h), Image.Resampling.BILINEAR)
            blurred = small.filter(ImageFilter.GaussianBlur(radius=14))
            # Convert RGBA -> Cairo ARGB32 (BGRA on little-endian, premultiplied)
            r, g, b, a = blurred.split()
            bgra = Image.merge("RGBA", (b, g, r, a)).tobytes()
            buf = bytearray(bgra)
            surf = cairo.ImageSurface.create_for_data(buf, cairo.FORMAT_ARGB32, target_w, target_h)
            # Keep buffer alive on surface via a wrapper copy
            copy = cairo.ImageSurface(cairo.FORMAT_ARGB32, target_w, target_h)
            ctx = cairo.Context(copy)
            ctx.set_source_surface(surf, 0, 0)
            ctx.paint()
            return copy
    except Exception:
        return None


def _lerp(a: float, b: float, t: float) -> float:
    return a + (b - a) * t


def _ease_out_back(t: float) -> float:
    c1 = 1.70158
    c3 = c1 + 1.0
    x = max(0.0, min(1.0, t))
    return 1.0 + c3 * ((x - 1.0) ** 3) + c1 * ((x - 1.0) ** 2)


def _pixbuf_to_surface(pixbuf: GdkPixbuf.Pixbuf) -> cairo.ImageSurface:
    """Convert GdkPixbuf to a Cairo ARGB32 surface for crisp GPU-backed drawing."""
    w, h = pixbuf.get_width(), pixbuf.get_height()
    surf = cairo.ImageSurface(cairo.FORMAT_ARGB32, w, h)
    cr = cairo.Context(surf)
    Gdk.cairo_set_source_pixbuf(cr, pixbuf, 0, 0)
    cr.paint()
    return surf


class HaloAvatarWidget(Gtk.DrawingArea):
    """Circular user avatar with a 60fps rotating holographic OKLCH ring and keystroke flare pulses."""

    def __init__(self, avatar_path: Path | None, palette: dict[str, str], size: int = 128):
        super().__init__()
        self._size = size
        self._avatar_radius = size * 0.34
        self._palette = palette
        self._avatar_surface: cairo.ImageSurface | None = None
        self._start_t = time.monotonic()
        self._pulses: list[tuple[float, tuple[float, float, float]]] = []
        self._error_until = 0.0

        self.set_content_width(size)
        self.set_content_height(size)
        self.set_halign(Gtk.Align.CENTER)
        self.set_valign(Gtk.Align.CENTER)
        self._load_avatar(avatar_path)
        self.set_draw_func(self._on_draw)
        self.add_tick_callback(self._on_tick)

    def _load_avatar(self, path: Path | None) -> None:
        if not path or not path.is_file():
            return
        try:
            pb = GdkPixbuf.Pixbuf.new_from_file(str(path))
            w, h = pb.get_width(), pb.get_height()
            side = min(w, h)
            x0 = (w - side) // 2
            y0 = (h - side) // 2
            cropped = pb.new_subpixbuf(x0, y0, side, side)
            target = int(self._avatar_radius * 2 * 2)  # 2x for crisp HiDPI
            scaled = cropped.scale_simple(target, target, GdkPixbuf.InterpType.BILINEAR)
            if scaled:
                self._avatar_surface = _pixbuf_to_surface(scaled)
        except Exception:
            self._avatar_surface = None

    def trigger_flare(self, unlock: bool = False) -> None:
        now = time.monotonic()
        col = (1.0, 1.0, 1.0) if unlock else hex_to_rgb(self._palette["accent"])
        self._pulses.append((now, col))
        if len(self._pulses) > 8:
            self._pulses = self._pulses[-8:]
        self.queue_draw()

    def trigger_error(self) -> None:
        now = time.monotonic()
        self._error_until = now + 0.85
        self._pulses.append((now, (1.0, 0.45, 0.56)))
        self.queue_draw()

    def _on_tick(self, _widget, _frame_clock) -> bool:
        self.queue_draw()
        return True

    def _on_draw(self, _area, cr: cairo.Context, width: int, height: int) -> None:
        now = time.monotonic()
        elapsed = now - self._start_t
        cx = width * 0.5
        cy = height * 0.5
        av_r = min(width, height) * 0.34
        ring_r = av_r + 5.0

        ar, ag, ab = hex_to_rgb(self._palette["accent"])
        sr, sg, sb = hex_to_rgb(self._palette["secondary"])
        in_err = now < self._error_until
        if in_err:
            ar, ag, ab = (1.0, 0.46, 0.56)
            sr, sg, sb = (1.0, 0.32, 0.45)

        # 1. Soft breathing ambient OKLCH glow behind avatar
        breathe = 0.52 + 0.14 * math.sin(elapsed * 2.1)
        glow = cairo.RadialGradient(cx, cy, av_r * 0.65, cx, cy, ring_r + 18.0)
        glow.add_color_stop_rgba(0.0, ar, ag, ab, breathe * 0.52)
        glow.add_color_stop_rgba(0.55, sr, sg, sb, breathe * 0.24)
        glow.add_color_stop_rgba(1.0, ar, ag, ab, 0.0)
        cr.set_source(glow)
        cr.arc(cx, cy, ring_r + 18.0, 0.0, math.tau)
        cr.fill()

        # 2. Expanding concentric keystroke flare rings
        alive_pulses = []
        for t0, (pr, pg, pb) in self._pulses:
            age = (now - t0) / 0.55
            if age >= 1.0:
                continue
            alive_pulses.append((t0, (pr, pg, pb)))
            e = 1.0 - (1.0 - age) ** 3
            r_cur = ring_r + e * 22.0
            alpha = (1.0 - age) * 0.85
            cr.set_source_rgba(pr, pg, pb, alpha)
            cr.set_line_width(2.2 * (1.0 - age * 0.6))
            cr.arc(cx, cy, r_cur, 0.0, math.tau)
            cr.stroke()
        self._pulses = alive_pulses

        # 3. Rotating holographic conic ring (36 smooth arc segments + subtle aura)
        rot = elapsed * 0.78
        segments = 36
        step = math.tau / segments
        cr.set_line_cap(cairo.LINE_CAP_ROUND)
        for pass_idx in (0, 1):
            cr.set_line_width(7.2 if pass_idx == 0 else 3.3)
            alpha_mul = 0.24 if pass_idx == 0 else 0.96
            for i in range(segments):
                frac = i / segments
                a0 = rot + frac * math.tau
                a1 = a0 + step * 1.22
                # Smoothly blend accent -> secondary -> crisp white specular -> accent
                if frac < 0.36:
                    u = frac / 0.36
                    r_c, g_c, b_c = _lerp(ar, sr, u), _lerp(ag, sg, u), _lerp(ab, sb, u)
                elif frac < 0.56:
                    u = (frac - 0.36) / 0.20
                    r_c, g_c, b_c = _lerp(sr, 1.0, u), _lerp(sg, 0.99, u), _lerp(sb, 1.0, u)
                elif frac < 0.76:
                    u = (frac - 0.56) / 0.20
                    r_c, g_c, b_c = _lerp(1.0, ar, u), _lerp(0.99, ag, u), _lerp(1.0, ab, u)
                else:
                    r_c, g_c, b_c = ar, ag, ab
                cr.set_source_rgba(r_c, g_c, b_c, alpha_mul)
                cr.arc(cx, cy, ring_r, a0, a1)
                cr.stroke()

        # 4. Circular avatar (or stylish OKLCH initial fallback)
        cr.save()
        cr.arc(cx, cy, av_r, 0.0, math.tau)
        cr.clip()
        if self._avatar_surface is not None:
            sw = self._avatar_surface.get_width()
            sh = self._avatar_surface.get_height()
            scale = (av_r * 2.0) / max(1, min(sw, sh))
            cr.translate(cx - av_r, cy - av_r)
            cr.scale(scale, scale)
            cr.set_source_surface(self._avatar_surface, 0, 0)
            cr.paint()
        else:
            cr.set_source_rgba(ar, ag, ab, 0.28)
            cr.paint()
        cr.restore()

        # Subtle inner crystal bevel on avatar edge
        cr.set_source_rgba(1.0, 1.0, 1.0, 0.20)
        cr.set_line_width(1.2)
        cr.arc(cx, cy, av_r - 0.5, 0.0, math.tau)
        cr.stroke()


class PasswordOrbsWidget(Gtk.DrawingArea):
    """Live glowing OKLCH password orbs with spring-pop entrance and blinking caret."""

    def __init__(self, palette: dict[str, str]):
        super().__init__()
        self._palette = palette
        self._orbs: list[float] = []  # birth timestamps
        self._start_t = time.monotonic()
        self.set_content_height(26)
        self.set_hexpand(True)
        self.set_draw_func(self._on_draw)
        self.add_tick_callback(self._on_tick)

    def push_orb(self) -> None:
        self._orbs.append(time.monotonic())
        self.queue_draw()

    def pop_orb(self) -> None:
        if self._orbs:
            self._orbs.pop()
            self.queue_draw()

    def clear(self) -> None:
        self._orbs.clear()
        self.queue_draw()

    def _on_tick(self, _widget, _frame_clock) -> bool:
        self.queue_draw()
        return True

    def _on_draw(self, _area, cr: cairo.Context, width: int, height: int) -> None:
        now = time.monotonic()
        cy = height * 0.5
        ar, ag, ab = hex_to_rgb(self._palette["accent"])
        sr, sg, sb = hex_to_rgb(self._palette["secondary"])

        if not self._orbs:
            # Blinking OKLCH caret + refined placeholder
            blink = 0.22 + 0.78 * (0.5 + 0.5 * math.sin((now - self._start_t) * 5.2))
            cr.set_source_rgba(ar, ag, ab, blink)
            cr.rectangle(2.0, cy - 7.5, 2.0, 15.0)
            cr.fill()

            cr.set_source_rgba(0.92, 0.92, 0.96, 0.52)
            cr.select_font_face("Sans", cairo.FONT_SLANT_NORMAL, cairo.FONT_WEIGHT_NORMAL)
            cr.set_font_size(12.5)
            cr.move_to(11.0, cy + 4.5)
            cr.show_text("Digite sua senha...")
            return

        max_visible = max(6, int((width - 8) // 16))
        visible = self._orbs[-max_visible:]
        x = 9.0
        for idx, born in enumerate(visible):
            age = min(1.0, (now - born) / 0.22)
            scale = _ease_out_back(age)
            r = 4.6 * scale
            col = (ar, ag, ab) if idx % 2 == 0 else (sr, sg, sb)

            # Soft glow halo around orb
            glow = cairo.RadialGradient(x, cy, 0.5, x, cy, r * 2.4)
            glow.add_color_stop_rgba(0.0, col[0], col[1], col[2], 0.55)
            glow.add_color_stop_rgba(1.0, col[0], col[1], col[2], 0.0)
            cr.set_source(glow)
            cr.arc(x, cy, r * 2.4, 0.0, math.tau)
            cr.fill()

            # Core orb
            cr.set_source_rgba(col[0], col[1], col[2], 0.98)
            cr.arc(x, cy, max(0.5, r), 0.0, math.tau)
            cr.fill()

            # Tiny bright specular dot inside orb
            cr.set_source_rgba(1.0, 1.0, 1.0, 0.55)
            cr.arc(x - r * 0.28, cy - r * 0.28, max(0.4, r * 0.3), 0.0, math.tau)
            cr.fill()

            x += 15.5


class BackdropCanvasWidget(Gtk.DrawingArea):
    """Wallpaper + editorial scrim + 60fps floating OKLCH particles + subtle cursor light."""

    def __init__(self, wallpaper_path: Path | None, palette: dict[str, str], transparent_bg: bool = False):
        super().__init__()
        self._palette = palette
        self._transparent_bg = transparent_bg
        self._wp_surface: cairo.ImageSurface | None = None
        self._blur_surface: cairo.ImageSurface | None = None
        self._wp_w = 0
        self._wp_h = 0
        self._curtain = False
        self._cursor_x = -1.0
        self._cursor_y = -1.0
        self._glass_rects_provider = None
        self._start_t = time.monotonic()
        self._particles = [
            [random.random(), random.random(), 1.3 + random.random() * 2.8, random.random() * math.tau, 0.25 + random.random() * 0.55]
            for _ in range(42)
        ]

        if not transparent_bg and wallpaper_path and wallpaper_path.is_file():
            try:
                pb = GdkPixbuf.Pixbuf.new_from_file(str(wallpaper_path))
                self._wp_surface = _pixbuf_to_surface(pb)
                self._wp_w = pb.get_width()
                self._wp_h = pb.get_height()
                self._blur_surface = _build_blurred_surface(wallpaper_path)
            except Exception:
                self._wp_surface = None
                self._blur_surface = None

        self.set_hexpand(True)
        self.set_vexpand(True)
        self.set_draw_func(self._on_draw)
        self.add_tick_callback(self._on_tick)

    def set_glass_rects_provider(self, provider) -> None:
        """Callable returning list of (x, y, w, h, radius) for real frosted-glass backdrop blur."""
        self._glass_rects_provider = provider

    def set_curtain(self, curtain: bool) -> None:
        self._curtain = curtain
        self.queue_draw()

    def set_cursor(self, x: float, y: float) -> None:
        self._cursor_x = x
        self._cursor_y = y

    def _on_tick(self, _widget, _frame_clock) -> bool:
        self.queue_draw()
        return True

    def _on_draw(self, _area, cr: cairo.Context, width: int, height: int) -> None:
        if width <= 1 or height <= 1:
            return
        t = time.monotonic() - self._start_t
        ar, ag, ab = hex_to_rgb(self._palette["accent"])
        sr, sg, sb = hex_to_rgb(self._palette["secondary"])

        if not self._transparent_bg:
            if self._wp_surface is not None and self._wp_w > 0 and self._wp_h > 0:
                scale = max(width / self._wp_w, height / self._wp_h) * 1.02
                dx = (width - self._wp_w * scale) * 0.5
                dy = (height - self._wp_h * scale) * 0.5
                cr.save()
                cr.translate(dx, dy)
                cr.scale(scale, scale)
                cr.set_source_surface(self._wp_surface, 0, 0)
                cr.paint()
                cr.restore()
            else:
                bg = cairo.LinearGradient(0, 0, width * 0.4, height)
                bg.add_color_stop_rgb(0.0, 0.08, 0.08, 0.12)
                bg.add_color_stop_rgb(0.55, 0.14, 0.13, 0.21)
                bg.add_color_stop_rgb(1.0, 0.19, 0.14, 0.22)
                cr.set_source(bg)
                cr.paint()

        # Subtle floating OKLCH ambient embers (only when drawing static fallback/demo)
        if not self._transparent_bg:
            for p in self._particles:
                p[1] -= 0.00055 + p[2] * 0.00012
                p[0] += math.sin(t * 0.9 + p[3]) * 0.00025
                if p[1] < -0.02:
                    p[1] = 1.02
                    p[0] = random.random()
                if p[0] < -0.02:
                    p[0] = 1.02
                elif p[0] > 1.02:
                    p[0] = -0.02
                tw = 0.45 + 0.55 * math.sin(t * 2.0 + p[3])
                cr.set_source_rgba(ar, ag, ab, p[4] * tw * 0.55)
                cr.arc(p[0] * width, p[1] * height, p[2] * 0.8, 0.0, math.tau)
                cr.fill()

        # Editorial scrim (preserves center wallpaper clarity, frames left typography & right Halo module)
        if self._curtain:
            scrim = cairo.RadialGradient(
                width * 0.5, height * 0.46, min(width, height) * 0.18,
                width * 0.5, height * 0.46, max(width, height) * 0.72,
            )
            scrim.add_color_stop_rgba(0.0, 0.04, 0.04, 0.06, 0.06)
            scrim.add_color_stop_rgba(1.0, 0.04, 0.04, 0.06, 0.46)
            cr.set_source(scrim)
            cr.paint()
        else:
            scrim = cairo.LinearGradient(0, 0, width, 0)
            scrim.add_color_stop_rgba(0.0, 0.05, 0.04, 0.07, 0.48)
            scrim.add_color_stop_rgba(0.45, 0.05, 0.04, 0.07, 0.10)
            scrim.add_color_stop_rgba(1.0, 0.05, 0.04, 0.07, 0.52)
            cr.set_source(scrim)
            cr.paint()

        # Soft ambient cursor halo light
        if self._cursor_x >= 0 and self._cursor_y >= 0:
            cg = cairo.RadialGradient(
                self._cursor_x, self._cursor_y, 8.0,
                self._cursor_x, self._cursor_y, 180.0,
            )
            cg.add_color_stop_rgba(0.0, ar, ag, ab, 0.16)
            cg.add_color_stop_rgba(0.5, sr, sg, sb, 0.06)
            cg.add_color_stop_rgba(1.0, ar, ag, ab, 0.0)
            cr.set_source(cg)
            cr.arc(self._cursor_x, self._cursor_y, 180.0, 0.0, math.tau)
            cr.fill()

        # Real Gaussian frosted-glass backdrop behind floating Glass Bento panels
        if (
            not self._transparent_bg
            and not self._curtain
            and self._blur_surface is not None
            and self._glass_rects_provider is not None
        ):
            bw = self._blur_surface.get_width()
            bh = self._blur_surface.get_height()
            if bw > 0 and bh > 0:
                bscale = max(width / bw, height / bh) * 1.02
                bdx = (width - bw * bscale) * 0.5
                bdy = (height - bh * bscale) * 0.5
                for rx, ry, rw, rh, rad in self._glass_rects_provider():
                    if rw <= 2 or rh <= 2:
                        continue
                    cr.save()
                    _rounded_rect_path(cr, rx, ry, rw, rh, rad)
                    cr.clip()
                    cr.translate(bdx, bdy)
                    cr.scale(bscale, bscale)
                    cr.set_source_surface(self._blur_surface, 0, 0)
                    cr.paint()
                    cr.restore()
