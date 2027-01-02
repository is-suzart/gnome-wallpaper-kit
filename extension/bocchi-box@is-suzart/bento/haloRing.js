/**
 * Shared Bocchi Halo kinetic primitives for GNOME Shell (Polkit Auth & Bocchi Island).
 * - SpecularLine: 1.5px 5-stop Cairo crystal highlight bar (0 timers, 0% idle CPU).
 * - HaloAnimator + drawHaloRing: 60fps rotating holographic OKLCH ring + breathing aura
 *   + concentric flare pulses (auto-pauses when unmapped/paused/idle = 0% CPU at rest).
 * - PasswordOrbsOverlay: glowing dual-tone OKLCH orbs with spring-pop + blinking caret,
 *   transparently synced to St.PasswordEntry (preserves native peek eye & Caps Lock).
 * - triggerTabFlare: lightweight GPU Clutter pulse on tab clicks.
 */

import Cairo from 'gi://cairo';
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import St from 'gi://St';

import {hexToRgb, hexToRgbaCss} from '../palette.js';

const TAU = Math.PI * 2;
const PULSE_DURATION_S = 0.56;
const ORB_POP_S = 0.22;

function animationsEnabled() {
    try {
        return St.Settings.get().enable_animations !== false;
    } catch {
        return true;
    }
}

function nowSec() {
    return GLib.get_monotonic_time() / 1_000_000;
}

function lerp(a, b, t) {
    return a + (b - a) * t;
}

function roundedRectPath(cr, x, y, w, h, r) {
    const rad = Math.max(0, Math.min(r, w / 2, h / 2));
    cr.newSubPath();
    cr.arc(x + w - rad, y + rad, rad, -Math.PI / 2, 0);
    cr.arc(x + w - rad, y + h - rad, rad, 0, Math.PI / 2);
    cr.arc(x + rad, y + h - rad, rad, Math.PI / 2, Math.PI);
    cr.arc(x + rad, y + rad, rad, Math.PI, Math.PI * 1.5);
    cr.closePath();
}

function easeOutBack(t) {
    const c1 = 1.70158;
    const c3 = c1 + 1.0;
    const x = Math.max(0, Math.min(1, t));
    return 1 + c3 * ((x - 1) ** 3) + c1 * ((x - 1) ** 2);
}

/**
 * Crisp 5-stop crystal highlight line (transparent -> white -> accent -> secondary -> transparent).
 * Uses Cairo because GNOME Shell St CSS only supports 2-stop linear gradients.
 */
export class SpecularLine {
    constructor(palette, {marginH = 22, height = 2, opacity = 1.0} = {}) {
        this._palette = palette;
        this._marginH = marginH;
        this._opacity = opacity;

        this.actor = new St.DrawingArea({
            height,
            x_expand: true,
            reactive: false,
            style_class: 'bocchi-specular-line',
        });
        this._repaintId = this.actor.connect('repaint', area => this._draw(area));
    }

    applyPalette(palette) {
        this._palette = palette;
        this.actor?.queue_repaint();
    }

    _draw(area) {
        const cr = area.get_context();
        const [w, h] = area.get_surface_size();
        const pal = this._palette;
        if (w <= 2 || !pal) {
            cr.$dispose();
            return;
        }

        const x0 = Math.min(this._marginH, w * 0.15);
        const x1 = w - x0;
        const [ar, ag, ab] = hexToRgb(pal.accent || '#dfa0ac');
        const [sr, sg, sb] = hexToRgb(pal.secondary || pal.accent || '#deaa92');
        const op = this._opacity * (pal.light ? 0.72 : 1.0);

        const grad = new Cairo.LinearGradient(x0, 0, x1, 0);
        grad.addColorStopRGBA(0.0, ar, ag, ab, 0.0);
        grad.addColorStopRGBA(0.24, 1.0, 1.0, 1.0, 0.56 * op);
        grad.addColorStopRGBA(0.52, ar, ag, ab, 0.90 * op);
        grad.addColorStopRGBA(0.76, sr, sg, sb, 0.72 * op);
        grad.addColorStopRGBA(1.0, sr, sg, sb, 0.0);

        cr.setSource(grad);
        cr.rectangle(x0, 0, Math.max(1, x1 - x0), h);
        cr.fill();
        cr.$dispose();
    }

    destroy() {
        if (this.actor) {
            if (this._repaintId) {
                try {
                    this.actor.disconnect(this._repaintId);
                } catch {
                    // Ignore.
                }
                this._repaintId = 0;
            }
            this.actor.destroy();
            this.actor = null;
        }
    }
}

/**
 * Shared 60fps animation state for rotating OKLCH holographic rings + concentric flare waves.
 * Stops its GLib timer automatically whenever unmapped, paused with no active pulses, or destroyed.
 */
export class HaloAnimator {
    constructor(canvas, palette, {speed = 0.76, playing = true} = {}) {
        this._canvas = canvas;
        this._palette = palette;
        this._speed = speed;
        this._playing = playing;
        this._visible = true;
        this._destroyed = false;
        this._timerId = 0;
        this._rot = 0;
        this._lastTick = nowSec();
        this._startT = this._lastTick;
        this._pulses = [];
        this._errorUntil = 0;

        this._mappedId = canvas.connect('notify::mapped', () => this._syncTimer());
        this._destroyId = canvas.connect('destroy', () => this.destroy());
        this._syncTimer();
    }

    get palette() {
        return this._palette;
    }

    get playing() {
        return this._playing;
    }

    setPalette(palette) {
        this._palette = palette;
        if (!this._destroyed)
            this._canvas?.queue_repaint();
    }

    setPlaying(playing) {
        const next = Boolean(playing);
        if (this._playing === next)
            return;
        this._playing = next;
        this._lastTick = nowSec();
        this._syncTimer();
        if (!this._destroyed)
            this._canvas?.queue_repaint();
    }

    setVisible(visible) {
        this._visible = Boolean(visible);
        this._lastTick = nowSec();
        this._syncTimer();
    }

    triggerFlare(colorRgb = null) {
        if (this._destroyed)
            return;
        const t = nowSec();
        const col = colorRgb || hexToRgb(this._palette?.accent || '#dfa0ac');
        this._pulses.push({t0: t, col});
        if (this._pulses.length > 8)
            this._pulses = this._pulses.slice(-8);
        this._lastTick = t;
        this._syncTimer();
        this._canvas?.queue_repaint();
    }

    triggerError() {
        if (this._destroyed)
            return;
        const t = nowSec();
        this._errorUntil = t + 0.90;
        this.triggerFlare([1.0, 0.45, 0.56]);
    }

    _needsTick() {
        if (this._destroyed || !this._visible || !this._canvas?.mapped)
            return false;
        if (!animationsEnabled())
            return false;
        const t = nowSec();
        if (this._playing)
            return true;
        if (t < this._errorUntil)
            return true;
        return this._pulses.some(p => (t - p.t0) < PULSE_DURATION_S);
    }

    _syncTimer() {
        const need = this._needsTick();
        if (need && !this._timerId) {
            this._lastTick = nowSec();
            this._timerId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 16, () => {
                if (!this._needsTick()) {
                    this._timerId = 0;
                    if (!this._destroyed)
                        this._canvas?.queue_repaint();
                    return GLib.SOURCE_REMOVE;
                }
                const t = nowSec();
                const dt = Math.min(0.05, Math.max(0, t - this._lastTick));
                this._lastTick = t;
                if (this._playing)
                    this._rot = (this._rot + dt * this._speed) % TAU;
                this._canvas?.queue_repaint();
                return GLib.SOURCE_CONTINUE;
            });
        } else if (!need && this._timerId) {
            GLib.source_remove(this._timerId);
            this._timerId = 0;
        }
    }

    /**
     * Draw ambient aura, expanding flare pulses, and rotating holographic OKLCH ring.
     * Caller draws avatar/album art inside `innerRadius` after (or before) this call.
     */
    drawRing(cr, cx, cy, ringR, {lineWidth = 2.8, glowExtent = 16, flareExtent = 18} = {}) {
        const now = nowSec();
        const elapsed = now - this._startT;
        const pal = this._palette || {accent: '#dfa0ac', secondary: '#deaa92'};
        const inErr = now < this._errorUntil;
        const [ar, ag, ab] = inErr ? [1.0, 0.46, 0.56] : hexToRgb(pal.accent || '#dfa0ac');
        const [sr, sg, sb] = inErr ? [1.0, 0.32, 0.45] : hexToRgb(pal.secondary || pal.accent || '#deaa92');

        // 1. Soft breathing ambient OKLCH aura
        const auraMul = this._playing ? (0.48 + 0.14 * Math.sin(elapsed * 2.1)) : 0.18;
        const glow = new Cairo.RadialGradient(cx, cy, ringR * 0.62, cx, cy, ringR + glowExtent);
        glow.addColorStopRGBA(0.0, ar, ag, ab, auraMul * 0.52);
        glow.addColorStopRGBA(0.58, sr, sg, sb, auraMul * 0.22);
        glow.addColorStopRGBA(1.0, ar, ag, ab, 0.0);
        cr.setSource(glow);
        cr.arc(cx, cy, ringR + glowExtent, 0, TAU);
        cr.fill();

        // 2. Expanding concentric flare rings
        const alive = [];
        for (const p of this._pulses) {
            const age = (now - p.t0) / PULSE_DURATION_S;
            if (age >= 1.0)
                continue;
            alive.push(p);
            const ease = 1.0 - ((1.0 - age) ** 3);
            const rCur = ringR + ease * flareExtent;
            const alpha = (1.0 - age) * 0.85;
            cr.setSourceRGBA(p.col[0], p.col[1], p.col[2], alpha);
            cr.setLineWidth(Math.max(0.8, 2.2 * (1.0 - age * 0.6)));
            cr.arc(cx, cy, rCur, 0, TAU);
            cr.stroke();
        }
        this._pulses = alive;

        // 3. Rotating holographic conic ring (or resting soft rim when paused)
        if (!this._playing && !inErr) {
            cr.setSourceRGBA(ar, ag, ab, 0.42);
            cr.setLineWidth(Math.max(1.8, lineWidth * 0.72));
            cr.arc(cx, cy, ringR, 0, TAU);
            cr.stroke();
            return;
        }

        const segments = 36;
        const step = TAU / segments;
        cr.setLineCap(Cairo.LineCap.ROUND);
        for (let pass = 0; pass < 2; pass++) {
            cr.setLineWidth(pass === 0 ? lineWidth * 2.15 : lineWidth);
            const alpha = pass === 0 ? 0.24 : 0.96;
            for (let i = 0; i < segments; i++) {
                const frac = i / segments;
                const a0 = this._rot + frac * TAU;
                const a1 = a0 + step * 1.22;
                let r, g, b;
                if (frac < 0.36) {
                    const u = frac / 0.36;
                    r = lerp(ar, sr, u);
                    g = lerp(ag, sg, u);
                    b = lerp(ab, sb, u);
                } else if (frac < 0.56) {
                    const u = (frac - 0.36) / 0.20;
                    r = lerp(sr, 1.0, u);
                    g = lerp(sg, 0.99, u);
                    b = lerp(sb, 1.0, u);
                } else if (frac < 0.76) {
                    const u = (frac - 0.56) / 0.20;
                    r = lerp(1.0, ar, u);
                    g = lerp(0.99, ag, u);
                    b = lerp(1.0, ab, u);
                } else {
                    r = ar;
                    g = ag;
                    b = ab;
                }
                cr.setSourceRGBA(r, g, b, alpha);
                cr.arc(cx, cy, ringR, a0, a1);
                cr.stroke();
            }
        }
    }

    /**
     * Draw ambient OKLCH aura, expanding flare waves, and rotating holographic rim
     * around a rounded rectangle (e.g. Wallpaper Carousel active Halo Deck card).
     */
    drawRoundedRectFrame(cr, x, y, w, h, radius, {
        lineWidth = 2.6,
        glowExtent = 18,
        flareExtent = 16,
    } = {}) {
        if (w <= 4 || h <= 4)
            return;
        const now = nowSec();
        const elapsed = now - this._startT;
        const pal = this._palette || {accent: '#dfa0ac', secondary: '#deaa92'};
        const inErr = now < this._errorUntil;
        const [ar, ag, ab] = inErr ? [1.0, 0.46, 0.56] : hexToRgb(pal.accent || '#dfa0ac');
        const [sr, sg, sb] = inErr ? [1.0, 0.32, 0.45] : hexToRgb(pal.secondary || pal.accent || '#deaa92');

        // 1. Soft breathing dual-tone ambient OKLCH aura behind the card
        const auraMul = this._playing ? (0.46 + 0.14 * Math.sin(elapsed * 2.1)) : 0.20;
        const cx = x + w / 2;
        const cy = y + h / 2;
        const rx = w / 2 + glowExtent;
        const ry = h / 2 + glowExtent;
        cr.save();
        cr.translate(cx, cy);
        cr.scale(1.0, ry / Math.max(1, rx));
        const glow = new Cairo.RadialGradient(-rx * 0.14, -rx * 0.08, rx * 0.25, 0, 0, rx);
        glow.addColorStopRGBA(0.0, ar, ag, ab, auraMul * 0.56);
        glow.addColorStopRGBA(0.56, sr, sg, sb, auraMul * 0.26);
        glow.addColorStopRGBA(1.0, ar, ag, ab, 0.0);
        cr.setSource(glow);
        cr.arc(0, 0, rx, 0, TAU);
        cr.fill();
        cr.restore();

        // 2. Expanding concentric rounded-rect flare pulses
        const alive = [];
        for (const p of this._pulses) {
            const age = (now - p.t0) / PULSE_DURATION_S;
            if (age >= 1.0)
                continue;
            alive.push(p);
            const ease = 1.0 - ((1.0 - age) ** 3);
            const grow = ease * flareExtent;
            const alpha = (1.0 - age) * 0.82;
            cr.setSourceRGBA(p.col[0], p.col[1], p.col[2], alpha);
            cr.setLineWidth(Math.max(0.9, 2.2 * (1.0 - age * 0.55)));
            roundedRectPath(cr, x - grow, y - grow, w + grow * 2, h + grow * 2, radius + grow * 0.65);
            cr.stroke();
        }
        this._pulses = alive;

        // 3. Rotating holographic OKLCH rim — continuous rounded path with rotating 5-stop gradient
        // (zero segment seams/beading, razor-sharp corners, ultra-light GPU/Cairo cost)
        if (!this._playing && !inErr) {
            cr.setSourceRGBA(ar, ag, ab, 0.72);
            cr.setLineWidth(Math.max(2.0, lineWidth * 0.8));
            roundedRectPath(cr, x, y, w, h, radius);
            cr.stroke();
            return;
        }

        const halfDiag = Math.hypot(w, h) * 0.52;
        const dx = Math.cos(this._rot) * halfDiag;
        const dy = Math.sin(this._rot) * halfDiag;
        const buildRimGrad = alpha => {
            const grad = new Cairo.LinearGradient(cx - dx, cy - dy, cx + dx, cy + dy);
            grad.addColorStopRGBA(0.0, ar, ag, ab, alpha * 0.88);
            grad.addColorStopRGBA(0.28, sr, sg, sb, alpha * 0.94);
            grad.addColorStopRGBA(0.50, 1.0, 0.99, 1.0, alpha);
            grad.addColorStopRGBA(0.74, ar, ag, ab, alpha * 0.92);
            grad.addColorStopRGBA(1.0, sr, sg, sb, alpha * 0.86);
            return grad;
        };

        cr.setLineJoin(Cairo.LineJoin.ROUND);
        // Pass 0: soft continuous outer bloom
        cr.setLineWidth(lineWidth * 2.5);
        cr.setSource(buildRimGrad(0.24));
        roundedRectPath(cr, x, y, w, h, radius);
        cr.stroke();

        // Pass 1: crisp liquid-crystal holographic rim
        cr.setLineWidth(lineWidth);
        cr.setSource(buildRimGrad(0.96));
        roundedRectPath(cr, x, y, w, h, radius);
        cr.stroke();
    }

    destroy() {
        if (this._destroyed)
            return;
        this._destroyed = true;
        if (this._timerId) {
            GLib.source_remove(this._timerId);
            this._timerId = 0;
        }
        if (this._canvas) {
            if (this._mappedId) {
                try {
                    this._canvas.disconnect(this._mappedId);
                } catch {
                    // Ignore.
                }
                this._mappedId = 0;
            }
            if (this._destroyId) {
                try {
                    this._canvas.disconnect(this._destroyId);
                } catch {
                    // Ignore.
                }
                this._destroyId = 0;
            }
            this._canvas = null;
        }
        this._pulses = [];
    }
}

/**
 * Glowing dual-tone OKLCH password orbs overlaid transparently on a native St.PasswordEntry.
 * Automatically steps aside when the user reveals plain text via GNOME's peek-password button.
 */
export class PasswordOrbsOverlay {
    constructor(entry, palette, {onKeystroke = null} = {}) {
        this._entry = entry;
        this._palette = palette;
        this._onKeystroke = onKeystroke;
        this._destroyed = false;
        this._orbs = [];
        this._lastLen = 0;
        this._startT = nowSec();
        this._timerId = 0;
        this._signals = [];

        this.actor = new St.DrawingArea({
            x_expand: true,
            y_expand: true,
            reactive: false,
            style_class: 'bocchi-pw-orbs',
        });

        this._connect(this.actor, 'repaint', area => this._draw(area));
        this._connect(this.actor, 'notify::mapped', () => this._syncTimer());
        this._connect(this.actor, 'destroy', () => this.destroy());

        const ct = entry.clutter_text;
        if (ct) {
            this._lastLen = (ct.text || '').length;
            for (let i = 0; i < this._lastLen; i++)
                this._orbs.push(this._startT - 1);

            this._connect(ct, 'text-changed', () => this._onTextChanged());
            this._connect(ct, 'notify::password-char', () => this._syncVisibility());
            this._connect(ct, 'key-focus-in', () => this._syncTimer());
            this._connect(ct, 'key-focus-out', () => this._syncTimer());
        }
        this._connect(entry, 'notify::key-focus', () => this._syncTimer());
        this._connect(entry, 'notify::hint-text', () => this._syncNativeHint());
        this._connect(entry, 'notify::hint-actor', () => this._syncNativeHint());

        this._syncVisibility();
    }

    _connect(obj, sig, cb) {
        if (!obj)
            return;
        const id = obj.connect(sig, cb);
        this._signals.push([obj, id]);
    }

    isMasking() {
        if (this._destroyed || !this._entry?.clutter_text)
            return false;
        try {
            const pchar = this._entry.clutter_text.get_password_char();
            return Boolean(pchar && pchar !== 0 && pchar !== '\0');
        } catch {
            return true;
        }
    }

    applyPalette(palette) {
        this._palette = palette;
        if (!this._destroyed)
            this.actor?.queue_repaint();
    }

    _syncNativeHint() {
        if (this._destroyed || !this._entry)
            return;
        const mask = this.isMasking();
        try {
            const hintActor = this._entry.hint_actor;
            if (hintActor)
                hintActor.opacity = mask ? 0 : 255;
        } catch {
            // Best-effort native hint suppression.
        }
    }

    _syncVisibility() {
        if (this._destroyed)
            return;
        const mask = this.isMasking();
        this.actor.visible = mask;
        this._syncNativeHint();
        this._syncTimer();
        if (mask)
            this.actor.queue_repaint();
    }

    _onTextChanged() {
        if (this._destroyed || !this._entry?.clutter_text)
            return;
        const len = (this._entry.clutter_text.text || '').length;
        const t = nowSec();
        if (len > this._lastLen) {
            const added = len - this._lastLen;
            for (let i = 0; i < added; i++)
                this._orbs.push(t);
            this._onKeystroke?.();
        } else if (len < this._lastLen) {
            this._orbs = this._orbs.slice(0, len);
        }
        this._lastLen = len;
        this._syncTimer();
        this.actor?.queue_repaint();
    }

    _needsTick() {
        if (this._destroyed || !this.actor?.visible || !this.actor?.mapped)
            return false;
        if (!animationsEnabled())
            return false;
        const t = nowSec();
        if (this._orbs.some(born => (t - born) < ORB_POP_S + 0.04))
            return true;
        const focused = Boolean(
            this._entry?.has_key_focus?.() || this._entry?.clutter_text?.has_key_focus?.()
        );
        return focused && this._orbs.length === 0;
    }

    _syncTimer() {
        const need = this._needsTick();
        if (need && !this._timerId) {
            this._timerId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 18, () => {
                if (!this._needsTick()) {
                    this._timerId = 0;
                    if (!this._destroyed)
                        this.actor?.queue_repaint();
                    return GLib.SOURCE_REMOVE;
                }
                this.actor?.queue_repaint();
                return GLib.SOURCE_CONTINUE;
            });
        } else if (!need && this._timerId) {
            GLib.source_remove(this._timerId);
            this._timerId = 0;
        }
    }

    _draw(area) {
        const cr = area.get_context();
        const [w, h] = area.get_surface_size();
        if (w <= 4 || h <= 4 || !this.isMasking()) {
            cr.$dispose();
            return;
        }

        const now = nowSec();
        const pal = this._palette || {accent: '#dfa0ac', secondary: '#deaa92', fg: '#fcf9fa'};
        const [ar, ag, ab] = hexToRgb(pal.accent || '#dfa0ac');
        const [sr, sg, sb] = hexToRgb(pal.secondary || pal.accent || '#deaa92');
        const [fr, fg, fb] = hexToRgb(pal.fg || '#fcf9fa');
        const cy = h * 0.5;
        const padLeft = 14;
        const padRight = 40; // Reserve space for GNOME's native peek-password eye icon

        if (this._orbs.length === 0) {
            const focused = Boolean(
                this._entry?.has_key_focus?.() || this._entry?.clutter_text?.has_key_focus?.()
            );
            if (focused) {
                const blink = 0.20 + 0.80 * (0.5 + 0.5 * Math.sin((now - this._startT) * 5.2));
                cr.setSourceRGBA(ar, ag, ab, blink);
                cr.rectangle(padLeft, cy - 7.5, 2.0, 15.0);
                cr.fill();
            }

            cr.setSourceRGBA(fr, fg, fb, pal.light ? 0.52 : 0.48);
            cr.selectFontFace('Sans', Cairo.FontSlant.NORMAL, Cairo.FontWeight.NORMAL);
            cr.setFontSize(13.0);
            cr.moveTo(padLeft + (focused ? 9 : 1), cy + 4.5);
            cr.showText('Digite sua senha…');
            cr.$dispose();
            return;
        }

        const usableW = Math.max(48, w - padLeft - padRight);
        const step = 15.0;
        const maxVisible = Math.max(4, Math.floor(usableW / step));
        const visible = this._orbs.slice(-maxVisible);
        let x = padLeft + 6;

        for (let i = 0; i < visible.length; i++) {
            const age = Math.min(1.0, (now - visible[i]) / ORB_POP_S);
            const scale = animationsEnabled() ? easeOutBack(age) : 1.0;
            const r = 4.4 * scale;
            const [cr1, cg1, cb1] = (i % 2 === 0) ? [ar, ag, ab] : [sr, sg, sb];

            const glow = new Cairo.RadialGradient(x, cy, 0.5, x, cy, r * 2.35);
            glow.addColorStopRGBA(0.0, cr1, cg1, cb1, 0.55);
            glow.addColorStopRGBA(1.0, cr1, cg1, cb1, 0.0);
            cr.setSource(glow);
            cr.arc(x, cy, r * 2.35, 0, TAU);
            cr.fill();

            cr.setSourceRGBA(cr1, cg1, cb1, 0.98);
            cr.arc(x, cy, Math.max(0.5, r), 0, TAU);
            cr.fill();

            cr.setSourceRGBA(1.0, 1.0, 1.0, 0.58);
            cr.arc(x - r * 0.28, cy - r * 0.28, Math.max(0.4, r * 0.30), 0, TAU);
            cr.fill();

            x += step;
        }

        cr.$dispose();
    }

    destroy() {
        if (this._destroyed)
            return;
        this._destroyed = true;
        if (this._timerId) {
            GLib.source_remove(this._timerId);
            this._timerId = 0;
        }
        for (const [obj, id] of this._signals) {
            try {
                obj.disconnect(id);
            } catch {
                // Ignore.
            }
        }
        this._signals = [];
        try {
            if (this._entry?.hint_actor)
                this._entry.hint_actor.opacity = 255;
        } catch {
            // Ignore.
        }
        this._entry = null;
        this._orbs = [];
    }
}

/**
 * Lightweight GPU Clutter flare ring on a tab pill click (zero timers, self-cleaning).
 */
export function triggerTabFlare(layer, rect, palette) {
    if (!layer || !rect || !animationsEnabled())
        return;

    const accent = palette?.accent || '#dfa0ac';
    const flare = new St.Widget({
        reactive: false,
        x: rect.x,
        y: rect.y,
        width: rect.width,
        height: rect.height,
        style: `border: 1.5px solid ${hexToRgbaCss(accent, 0.85)}; border-radius: 999px; background-color: transparent;`,
    });
    flare.set_pivot_point(0.5, 0.5);
    flare.set_scale(0.86, 0.86);
    flare.opacity = 215;

    layer.add_child(flare);
    flare.ease({
        scale_x: 1.42,
        scale_y: 1.42,
        opacity: 0,
        duration: 340,
        mode: Clutter.AnimationMode.EASE_OUT_QUAD,
        onStopped: () => {
            try {
                flare.destroy();
            } catch {
                // Already destroyed with layer.
            }
        },
    });
}
