import Clutter from 'gi://Clutter';
import GObject from 'gi://GObject';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

const LAMP_DURATION_MS = 340;
const GLIDE_DURATION_MS = 280;
const LAMP_TILES = 22;

function clamp(v, lo, hi) {
    return Math.max(lo, Math.min(hi, v));
}

function easeInOutCubic(p) {
    return p < 0.5 ? 4 * p * p * p : 1 - Math.pow(-2 * p + 2, 3) / 2;
}

function animationsAllowed() {
    try {
        const st = St.Settings.get();
        if (st.enable_animations === false)
            return false;
        if (st.reduced_motion === St.ReducedMotion.REDUCE)
            return false;
        return true;
    } catch {
        return true;
    }
}

export const BocchiMagicLampEffect = GObject.registerClass(
class BocchiMagicLampEffect extends Clutter.DeformEffect {
    _init({iconRect, position, unminimize, duration, onFinished}) {
        super._init();
        this._iconRect = iconRect;
        this._position = position || 'bottom';
        this._unminimize = Boolean(unminimize);
        this._duration = duration || LAMP_DURATION_MS;
        this._onFinished = onFinished;
        this._progress = this._unminimize ? 1.0 : 0.0;
        this._timeline = null;
        this._newFrameId = 0;
        this._stoppedId = 0;
        this._finished = false;
        this._actorX = 0;
        this._actorY = 0;
        this._actorW = 1;
        this._actorH = 1;

        this.set_n_tiles(LAMP_TILES, LAMP_TILES);
    }

    vfunc_set_actor(actor) {
        if (!actor && this._timeline)
            this._stopTimeline();
        super.vfunc_set_actor(actor);
        if (actor && !this._timeline && !this._finished) {
            this._actorX = actor.x;
            this._actorY = actor.y;
            this._actorW = Math.max(1, actor.width);
            this._actorH = Math.max(1, actor.height);
            this._startTimeline(actor);
        }
    }

    vfunc_modify_paint_volume(_paintVolume) {
        // Deformed vertices extend toward the dock icon outside the resting actor box.
        return false;
    }

    _startTimeline(actor) {
        this._timeline = new Clutter.Timeline({
            actor,
            duration: this._duration,
        });
        this._newFrameId = this._timeline.connect('new-frame', () => {
            const raw = clamp(this._timeline.get_progress(), 0, 1);
            this._progress = this._unminimize ? (1.0 - raw) : raw;
            const slidePhase = clamp((this._progress - 0.16) / 0.84, 0, 1);
            const slideE = easeInOutCubic(slidePhase);
            const alpha = clamp(1 - Math.pow(slideE, 2.5), 0, 1);
            if (this.actor)
                this.actor.opacity = Math.round(255 * alpha);
            this.invalidate();
        });
        this._stoppedId = this._timeline.connect('stopped', () => {
            this._finish();
        });
        if (this._unminimize)
            actor.opacity = 0;
        this.invalidate();
        this._timeline.start();
    }

    _stopTimeline() {
        if (!this._timeline)
            return;
        if (this._newFrameId) {
            this._timeline.disconnect(this._newFrameId);
            this._newFrameId = 0;
        }
        if (this._stoppedId) {
            this._timeline.disconnect(this._stoppedId);
            this._stoppedId = 0;
        }
        try {
            this._timeline.stop();
        } catch {
            // Timeline may already be stopped.
        }
        this._timeline = null;
    }

    cancel() {
        this._stopTimeline();
        this._finish();
    }

    _finish() {
        if (this._finished)
            return;
        this._finished = true;
        this._stopTimeline();
        const cb = this._onFinished;
        this._onFinished = null;
        cb?.();
    }

    vfunc_deform_vertex(w, h, v) {
        const p = this._progress;
        if (p <= 0.0001 || !(w > 0 && h > 0))
            return;

        const r = this._iconRect;
        const sx = w / this._actorW;
        const sy = h / this._actorH;
        const tx0 = (r.x - this._actorX) * sx;
        const tx1 = (r.x + r.width - this._actorX) * sx;
        const tcx = (tx0 + tx1) * 0.5;
        const ty0 = (r.y - this._actorY) * sy;
        const ty1 = (r.y + r.height - this._actorY) * sy;
        const tcy = (ty0 + ty1) * 0.5;

        const u = v.tx;
        const s = v.ty;
        const pullPhase = clamp(p * 1.35, 0, 1);
        const slidePhase = clamp((p - 0.16) / 0.84, 0, 1);
        const slideE = easeInOutCubic(slidePhase);

        if (this._position === 'left' || this._position === 'right') {
            const dist = this._position === 'left' ? u : (1.0 - u);
            const funnel = easeInOutCubic(clamp(pullPhase * 1.3 - dist * 0.55, 0, 1));
            const topY = ty0 * funnel;
            const botY = h * (1.0 - funnel) + ty1 * funnel;
            v.y = topY + s * (botY - topY);
            const origX = u * w;
            v.x = origX * (1.0 - slideE) + tcx * slideE;
        } else {
            const dist = 1.0 - s;
            const funnel = easeInOutCubic(clamp(pullPhase * 1.3 - dist * 0.55, 0, 1));
            const leftX = tx0 * funnel;
            const rightX = w * (1.0 - funnel) + tx1 * funnel;
            v.x = leftX + u * (rightX - leftX);
            const origY = s * h;
            v.y = origY * (1.0 - slideE) + tcy * slideE;
        }
    }
});

export class DockMinimizeController {
    constructor({getSettings, getTargetForWindow, onPulseApp}) {
        this._getSettings = getSettings;
        this._getTargetForWindow = getTargetForWindow;
        this._onPulseApp = onPulseApp;
        this._activeEffects = new Map();
        this._windowTracker = Shell.WindowTracker.get_default();
        this._minId = 0;
        this._unminId = 0;
        this._install();
    }

    _mode() {
        try {
            return this._getSettings()?.get_string('minimize-animation') || 'magic-lamp';
        } catch {
            return 'magic-lamp';
        }
    }

    _install() {
        const shellwm = global.window_manager;
        if (!shellwm)
            return;
        // Connected after Main.wm's own handlers so we seamlessly hijack active minimize/unminimize animations.
        this._minId = shellwm.connect('minimize', (wm, actor) => this._onMinimize(wm, actor));
        this._unminId = shellwm.connect('unminimize', (wm, actor) => this._onUnminimize(wm, actor));
    }

    _clearEffect(actor) {
        const rec = this._activeEffects.get(actor);
        if (!rec)
            return;
        this._activeEffects.delete(actor);
        if (rec.destroyId) {
            try {
                actor.disconnect(rec.destroyId);
            } catch {
                // Actor already disposed.
            }
        }
        try {
            rec.effect?.cancel?.();
            if (actor.get_effect('bocchi-magic-lamp'))
                actor.remove_effect_by_name('bocchi-magic-lamp');
            actor.set_opacity(255);
            actor.set_scale(1.0, 1.0);
        } catch {
            // Actor already disposed.
        }
    }

    _resolveTarget(win) {
        const target = this._getTargetForWindow?.(win);
        if (target?.rect && target.rect.width > 0 && target.rect.height > 0)
            return target;

        const [ok, geom] = win.get_icon_geometry();
        const pos = this._getSettings?.()?.get_string('position') || 'bottom';
        if (ok && geom && geom.width > 0 && geom.height > 0)
            return {rect: {x: geom.x, y: geom.y, width: geom.width, height: geom.height}, position: pos, appId: null};

        const mon = Main.layoutManager.monitors[win.get_monitor()] ?? Main.layoutManager.primaryMonitor;
        if (!mon)
            return null;
        if (pos === 'left')
            return {rect: {x: mon.x + 12, y: mon.y + Math.round(mon.height / 2) - 20, width: 40, height: 40}, position: 'left', appId: null};
        if (pos === 'right')
            return {rect: {x: mon.x + mon.width - 52, y: mon.y + Math.round(mon.height / 2) - 20, width: 40, height: 40}, position: 'right', appId: null};
        return {rect: {x: mon.x + Math.round(mon.width / 2) - 20, y: mon.y + mon.height - 52, width: 40, height: 40}, position: 'bottom', appId: null};
    }

    _onMinimize(shellwm, actor) {
        const mode = this._mode();
        const wm = Main.wm;
        if (mode === 'native' || !animationsAllowed() || !wm || !actor?.meta_window)
            return;
        if (!wm._minimizing?.has(actor))
            return;

        const target = this._resolveTarget(actor.meta_window);
        if (!target)
            return;

        const appId = target.appId || this._windowTracker.get_window_app(actor.meta_window)?.get_id?.() || null;

        this._clearEffect(actor);
        // Remove from wm._minimizing before cancelling GNOME's ease so its onStopped
        // callback becomes a no-op instead of immediately calling completed_minimize().
        wm._minimizing.delete(actor);
        actor.remove_all_transitions();
        wm._minimizing.add(actor);
        const bufRect = actor.meta_window.get_buffer_rect();
        actor.set_position(bufRect.x, bufRect.y);
        actor.set_scale(1.0, 1.0);
        actor.set_pivot_point(0, 0);
        actor.opacity = 255;

        if (mode === 'bento-glide') {
            const r = target.rect;
            const xScale = Math.max(0.08, r.width / Math.max(1, actor.width));
            const yScale = Math.max(0.08, r.height / Math.max(1, actor.height));
            actor.ease({
                x: r.x,
                y: r.y,
                scale_x: xScale,
                scale_y: yScale,
                opacity: 0,
                duration: GLIDE_DURATION_MS,
                mode: Clutter.AnimationMode.EASE_IN_OUT_CUBIC,
                onStopped: () => {
                    if (appId)
                        this._onPulseApp?.(appId);
                    wm._minimizeWindowDone(shellwm, actor);
                },
            });
            return;
        }

        // Magic Lamp
        const finish = () => {
            if (!this._activeEffects.has(actor))
                return;
            this._activeEffects.delete(actor);
            try {
                if (actor.get_effect('bocchi-magic-lamp'))
                    actor.remove_effect_by_name('bocchi-magic-lamp');
                actor.set_opacity(255);
                actor.set_scale(1.0, 1.0);
            } catch {
                // Actor disposed.
            }
            if (appId)
                this._onPulseApp?.(appId);
            wm._minimizeWindowDone(shellwm, actor);
        };

        const effect = new BocchiMagicLampEffect({
            iconRect: target.rect,
            position: target.position,
            unminimize: false,
            duration: LAMP_DURATION_MS,
            onFinished: finish,
        });
        const destroyId = actor.connect('destroy', () => {
            this._activeEffects.delete(actor);
            effect.cancel();
        });
        this._activeEffects.set(actor, {effect, destroyId});
        actor.add_effect_with_name('bocchi-magic-lamp', effect);
    }

    _onUnminimize(shellwm, actor) {
        const mode = this._mode();
        const wm = Main.wm;
        if (mode === 'native' || !animationsAllowed() || !wm || !actor?.meta_window)
            return;
        if (!wm._unminimizing?.has(actor))
            return;

        const target = this._resolveTarget(actor.meta_window);
        if (!target)
            return;

        const appId = target.appId || this._windowTracker.get_window_app(actor.meta_window)?.get_id?.() || null;

        this._clearEffect(actor);
        // Suppress GNOME's onStopped callback while cancelling its default ease.
        wm._unminimizing.delete(actor);
        actor.remove_all_transitions();
        wm._unminimizing.add(actor);
        actor.set_pivot_point(0, 0);

        const bufRect = actor.meta_window.get_buffer_rect();
        if (appId)
            this._onPulseApp?.(appId);

        if (mode === 'bento-glide') {
            const r = target.rect;
            actor.set_position(r.x, r.y);
            actor.set_scale(
                Math.max(0.08, r.width / Math.max(1, actor.width)),
                Math.max(0.08, r.height / Math.max(1, actor.height))
            );
            actor.opacity = 0;
            actor.show();
            actor.ease({
                x: bufRect.x,
                y: bufRect.y,
                scale_x: 1.0,
                scale_y: 1.0,
                opacity: 255,
                duration: GLIDE_DURATION_MS,
                mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
                onStopped: () => wm._unminimizeWindowDone(shellwm, actor),
            });
            return;
        }

        // Magic Lamp unroll
        actor.set_position(bufRect.x, bufRect.y);
        actor.set_scale(1.0, 1.0);
        actor.show();

        const finish = () => {
            if (!this._activeEffects.has(actor))
                return;
            this._activeEffects.delete(actor);
            try {
                if (actor.get_effect('bocchi-magic-lamp'))
                    actor.remove_effect_by_name('bocchi-magic-lamp');
                actor.set_opacity(255);
                actor.set_scale(1.0, 1.0);
            } catch {
                // Actor disposed.
            }
            wm._unminimizeWindowDone(shellwm, actor);
        };

        const effect = new BocchiMagicLampEffect({
            iconRect: target.rect,
            position: target.position,
            unminimize: true,
            duration: LAMP_DURATION_MS,
            onFinished: finish,
        });
        const destroyId = actor.connect('destroy', () => {
            this._activeEffects.delete(actor);
            effect.cancel();
        });
        this._activeEffects.set(actor, {effect, destroyId});
        actor.add_effect_with_name('bocchi-magic-lamp', effect);
    }

    destroy() {
        const shellwm = global.window_manager;
        if (shellwm) {
            if (this._minId) {
                shellwm.disconnect(this._minId);
                this._minId = 0;
            }
            if (this._unminId) {
                shellwm.disconnect(this._unminId);
                this._unminId = 0;
            }
        }
        for (const actor of [...this._activeEffects.keys()])
            this._clearEffect(actor);
        this._activeEffects.clear();
    }
}
