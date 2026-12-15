import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import St from 'gi://St';
import {InjectionManager} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Background from 'resource:///org/gnome/shell/ui/background.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

export const TRANSITION_MODES = ['zoom', 'circular', 'diagonal', 'organic'];
const MODE_INDEX = {zoom: 0.0, circular: 1.0, diagonal: 2.0, organic: 3.0};
const DEFAULT_ACCENT = [0.66, 0.78, 0.96];
const ACCENT_RE = /@define-color\s+(?:wc_83b9b8|wc_secondary)\s+#([0-9a-fA-F]{6})\s*;/;

const OUTGOING_DECL = `
uniform float u_progress;
uniform float u_mode;
uniform vec2 u_origin;
uniform float u_aspect;
uniform vec3 u_accent;

float wc_hash(vec2 p) {
    return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
}

float wc_noise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    return mix(
        mix(wc_hash(i + vec2(0.0, 0.0)), wc_hash(i + vec2(1.0, 0.0)), u.x),
        mix(wc_hash(i + vec2(0.0, 1.0)), wc_hash(i + vec2(1.0, 1.0)), u.x),
        u.y
    );
}

float wc_fbm(vec2 p) {
    float v = 0.0;
    float a = 0.5;
    for (int i = 0; i < 4; i++) {
        v += a * wc_noise(p);
        p *= 2.05;
        a *= 0.5;
    }
    return v;
}

vec4 wc_blur(vec2 uv, float radius, float aspect) {
    vec4 acc = texture2D(cogl_sampler0, uv) * 0.24;
    vec2 off = vec2(radius / max(aspect, 0.1), radius);
    acc += texture2D(cogl_sampler0, clamp(uv + vec2( off.x,  0.0), 0.0, 1.0)) * 0.12;
    acc += texture2D(cogl_sampler0, clamp(uv + vec2(-off.x,  0.0), 0.0, 1.0)) * 0.12;
    acc += texture2D(cogl_sampler0, clamp(uv + vec2( 0.0,  off.y), 0.0, 1.0)) * 0.12;
    acc += texture2D(cogl_sampler0, clamp(uv + vec2( 0.0, -off.y), 0.0, 1.0)) * 0.12;
    acc += texture2D(cogl_sampler0, clamp(uv + vec2( off.x,  off.y) * 0.72, 0.0, 1.0)) * 0.07;
    acc += texture2D(cogl_sampler0, clamp(uv + vec2(-off.x,  off.y) * 0.72, 0.0, 1.0)) * 0.07;
    acc += texture2D(cogl_sampler0, clamp(uv + vec2( off.x, -off.y) * 0.72, 0.0, 1.0)) * 0.07;
    acc += texture2D(cogl_sampler0, clamp(uv + vec2(-off.x, -off.y) * 0.72, 0.0, 1.0)) * 0.07;
    return acc;
}
`;

const OUTGOING_POST = `
vec2 uv = cogl_tex_coord_in[0].xy;
float p = clamp(u_progress, 0.0, 1.0);
if (p <= 0.0001) {
    // Keep initial frame intact.
} else if (p >= 0.9999) {
    cogl_color_out = vec4(0.0);
} else if (u_mode < 0.5) {
    float bell = sin(p * 3.14159265);
    float scale = 1.0 + p * 0.075;
    vec2 zUv = clamp((uv - 0.5) / scale + 0.5, 0.0, 1.0);
    vec4 col = wc_blur(zUv, bell * 0.032, u_aspect);
    float alpha = 1.0 - smoothstep(0.24, 0.74, p);
    cogl_color_out = col * (alpha * cogl_color_in.a);
} else if (u_mode < 1.5) {
    vec2 d = (uv - u_origin) * vec2(u_aspect, 1.0);
    float dist = length(d);
    float soft = 0.045;
    float maxR = length(vec2(u_aspect, 1.0)) + soft;
    float ease = 1.0 - pow(1.0 - p, 3.0);
    float radius = mix(-soft, maxR, ease);
    float keep = smoothstep(radius - soft, radius + soft, dist);
    float ring = exp(-pow((dist - radius) / 0.028, 2.0)) * (1.0 - p);
    vec4 outCol = cogl_color_out * keep;
    float glowA = ring * 0.52;
    outCol.rgb += u_accent * glowA;
    outCol.a = clamp(outCol.a + glowA * 0.35, 0.0, 1.0);
    cogl_color_out = outCol;
} else if (u_mode < 2.5) {
    float soft = 0.045;
    float ease = 1.0 - pow(1.0 - p, 3.2);
    float proj = (uv.x * 0.866 + uv.y * 0.5) / 1.366;
    float edge = mix(-soft, 1.0 + soft, ease);
    float keep = smoothstep(edge - soft, edge + soft, proj);
    float line = exp(-pow((proj - edge) / 0.024, 2.0)) * sin(p * 3.14159265);
    vec4 outCol = cogl_color_out * keep;
    float glowA = line * 0.45;
    outCol.rgb += u_accent * glowA;
    outCol.a = clamp(outCol.a + glowA * 0.30, 0.0, 1.0);
    cogl_color_out = outCol;
} else {
    float soft = 0.055;
    float n = wc_fbm(uv * vec2(5.2 * u_aspect, 5.2));
    float distBias = length((uv - u_origin) * vec2(u_aspect, 1.0)) * 0.28;
    float field = mix(n, distBias + n * 0.65, 0.52);
    float thresh = mix(-soft - 0.08, 1.28 + soft, p);
    float keep = smoothstep(thresh - soft, thresh + soft, field);
    float ember = exp(-pow((field - thresh) / 0.042, 2.0)) * sin(p * 3.14159265);
    vec4 outCol = cogl_color_out * keep;
    float glowA = ember * 0.78;
    outCol.rgb += (u_accent * 1.15 + vec3(0.22)) * glowA;
    outCol.a = clamp(outCol.a + glowA * 0.45, 0.0, 1.0);
    cogl_color_out = outCol;
}
`;

const INCOMING_ZOOM_DECL = `
uniform float u_progress;
uniform float u_aspect;

vec4 wc_in_blur(vec2 uv, float radius, float aspect) {
    vec4 acc = texture2D(cogl_sampler0, uv) * 0.24;
    vec2 off = vec2(radius / max(aspect, 0.1), radius);
    acc += texture2D(cogl_sampler0, clamp(uv + vec2( off.x,  0.0), 0.0, 1.0)) * 0.12;
    acc += texture2D(cogl_sampler0, clamp(uv + vec2(-off.x,  0.0), 0.0, 1.0)) * 0.12;
    acc += texture2D(cogl_sampler0, clamp(uv + vec2( 0.0,  off.y), 0.0, 1.0)) * 0.12;
    acc += texture2D(cogl_sampler0, clamp(uv + vec2( 0.0, -off.y), 0.0, 1.0)) * 0.12;
    acc += texture2D(cogl_sampler0, clamp(uv + vec2( off.x,  off.y) * 0.72, 0.0, 1.0)) * 0.07;
    acc += texture2D(cogl_sampler0, clamp(uv + vec2(-off.x,  off.y) * 0.72, 0.0, 1.0)) * 0.07;
    acc += texture2D(cogl_sampler0, clamp(uv + vec2( off.x, -off.y) * 0.72, 0.0, 1.0)) * 0.07;
    acc += texture2D(cogl_sampler0, clamp(uv + vec2(-off.x, -off.y) * 0.72, 0.0, 1.0)) * 0.07;
    return acc;
}
`;

const INCOMING_ZOOM_POST = `
vec2 uv = cogl_tex_coord_in[0].xy;
float p = clamp(u_progress, 0.0, 1.0);
if (p < 0.9999) {
    float bell = sin(p * 3.14159265);
    float scale = 1.075 - p * 0.075;
    vec2 zUv = clamp((uv - 0.5) / scale + 0.5, 0.0, 1.0);
    vec4 col = wc_in_blur(zUv, bell * 0.032, u_aspect);
    cogl_color_out = col * cogl_color_in.a;
}
`;

const OutgoingTransitionEffect = GObject.registerClass(
class OutgoingTransitionEffect extends Clutter.ShaderEffect {
    _init({mode, origin, aspect, accent}) {
        super._init();
        this._progress = 0.0;
        this._mode = MODE_INDEX[mode] ?? 0.0;
        this._origin = origin ?? [0.5, 0.5];
        this._aspect = aspect || (16 / 9);
        this._accent = accent ?? DEFAULT_ACCENT;
    }

    vfunc_get_static_snippet() {
        return Cogl.Snippet.new(Cogl.SnippetHook.FRAGMENT, OUTGOING_DECL, OUTGOING_POST);
    }

    vfunc_paint_target(...args) {
        this.set_uniform_float('u_progress', 1, [this._progress]);
        this.set_uniform_float('u_mode', 1, [this._mode]);
        this.set_uniform_float('u_origin', 2, this._origin);
        this.set_uniform_float('u_aspect', 1, [this._aspect]);
        this.set_uniform_float('u_accent', 3, this._accent);
        super.vfunc_paint_target(...args);
    }

    setProgress(value) {
        this._progress = value;
        this.queue_repaint();
    }
});

const IncomingZoomEffect = GObject.registerClass(
class IncomingZoomEffect extends Clutter.ShaderEffect {
    _init(aspect) {
        super._init();
        this._progress = 0.0;
        this._aspect = aspect || (16 / 9);
    }

    vfunc_get_static_snippet() {
        return Cogl.Snippet.new(Cogl.SnippetHook.FRAGMENT, INCOMING_ZOOM_DECL, INCOMING_ZOOM_POST);
    }

    vfunc_paint_target(...args) {
        this.set_uniform_float('u_progress', 1, [this._progress]);
        this.set_uniform_float('u_aspect', 1, [this._aspect]);
        super.vfunc_paint_target(...args);
    }

    setProgress(value) {
        this._progress = value;
        this.queue_repaint();
    }
});

function readCurrentAccentRgb() {
    try {
        const path = GLib.build_filenamev([
            GLib.get_user_state_dir(), 'wallpaper-carousel-palette', 'current', 'palette.css',
        ]);
        if (!GLib.file_test(path, GLib.FileTest.EXISTS))
            return DEFAULT_ACCENT;
        const [ok, bytes] = GLib.file_get_contents(path);
        if (!ok)
            return DEFAULT_ACCENT;
        const text = new TextDecoder().decode(bytes);
        const match = ACCENT_RE.exec(text);
        if (!match)
            return DEFAULT_ACCENT;
        const hex = match[1];
        return [
            parseInt(hex.slice(0, 2), 16) / 255,
            parseInt(hex.slice(2, 4), 16) / 255,
            parseInt(hex.slice(4, 6), 16) / 255,
        ];
    } catch {
        return DEFAULT_ACCENT;
    }
}

function pointerOriginForMonitor(monitorIndex) {
    const monitor = Main.layoutManager.monitors?.[monitorIndex];
    if (!monitor || monitor.width <= 0 || monitor.height <= 0)
        return [0.5, 0.5];
    const [px, py] = global.get_pointer();
    const inside = px >= monitor.x && px <= monitor.x + monitor.width &&
        py >= monitor.y && py <= monitor.y + monitor.height;
    if (!inside)
        return [0.5, 0.5];
    return [
        Math.min(0.96, Math.max(0.04, (px - monitor.x) / monitor.width)),
        Math.min(0.96, Math.max(0.04, (py - monitor.y) / monitor.height)),
    ];
}

export class WallpaperTransitions {
    constructor(settings, {onTransitionStart = null, onTransitionEnd = null} = {}) {
        this._settings = settings;
        this._onTransitionStart = onTransitionStart;
        this._onTransitionEnd = onTransitionEnd;
        this._active = new Map();
        this._pendingDestroyIds = new Set();
        this._injections = new InjectionManager();
        const self = this;

        this._injections.overrideMethod(
            Background.BackgroundManager.prototype,
            '_swapBackgroundActor',
            original => function () {
                if (!self._handleSwap(this))
                    original.call(this);
            }
        );
    }

    canAnimate() {
        return !Main.layoutManager.screenTransition.visible &&
            St.Settings.get().enable_animations;
    }

    getMode() {
        const value = this._settings.get_string('transition-type');
        return TRANSITION_MODES.includes(value) ? value : 'zoom';
    }

    getDuration() {
        const ms = this._settings.get_int('transition-duration');
        return Math.min(1400, Math.max(250, ms || 680));
    }

    _isDesktopManager(manager) {
        return Boolean(Main.layoutManager._bgManagers?.includes(manager));
    }

    _deferDestroy(actor, effect) {
        const id = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._pendingDestroyIds.delete(id);
            try {
                if (effect)
                    actor.remove_effect(effect);
                delete actor._wcTransitioningOut;
                actor.destroy();
            } catch {
                // Actor already disposed.
            }
            return GLib.SOURCE_REMOVE;
        });
        this._pendingDestroyIds.add(id);
    }

    _handleSwap(manager) {
        if (!this._isDesktopManager(manager) || !this.canAnimate())
            return false;

        const oldActor = manager.backgroundActor;
        const newActor = manager._newBackgroundActor;
        if (!oldActor || !newActor)
            return false;

        this._finishForManager(manager, true);

        const mode = this.getMode();
        const duration = this.getDuration();
        const monitorIndex = manager._monitorIndex ?? Main.layoutManager.primaryIndex;
        const monitor = Main.layoutManager.monitors?.[monitorIndex];
        const aspect = monitor && monitor.height > 0 ? monitor.width / monitor.height : 16 / 9;
        const origin = pointerOriginForMonitor(monitorIndex);
        const accent = readCurrentAccentRgb();
        const isPrimary = monitorIndex === Main.layoutManager.primaryIndex;

        if (isPrimary)
            this._onTransitionStart?.(manager, duration);

        oldActor._wcTransitioningOut = true;
        // Drop opacity by 1/255 so MetaBackgroundActor's opaque culling never skips
        // painting newActor underneath while the shader cuts away oldActor.
        oldActor.opacity = 254;

        manager.backgroundActor = newActor;
        manager._newBackgroundActor = null;
        manager.emit('changed');

        let outEffect = null;
        let inEffect = null;
        try {
            outEffect = new OutgoingTransitionEffect({mode, origin, aspect, accent});
            oldActor.add_effect_with_name('wc-transition-out', outEffect);
            if (mode === 'zoom') {
                inEffect = new IncomingZoomEffect(aspect);
                newActor.add_effect_with_name('wc-transition-in', inEffect);
            }
        } catch (error) {
            console.warn(`Wallpaper Carousel (transition shader): ${error.message}`);
            if (outEffect)
                oldActor.remove_effect(outEffect);
            if (inEffect)
                newActor.remove_effect(inEffect);
            delete oldActor._wcTransitioningOut;
            oldActor.ease({
                opacity: 0,
                duration: Background.FADE_ANIMATION_TIME,
                mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                onComplete: () => {
                    if (isPrimary)
                        this._onTransitionEnd?.(manager);
                    oldActor.destroy();
                },
            });
            return true;
        }

        const timeline = new Clutter.Timeline({actor: oldActor, duration});
        const entry = {
            manager,
            oldActor,
            newActor,
            outEffect,
            inEffect,
            timeline,
            isPrimary,
            done: false,
            signals: [],
            destroyIds: [],
            safetyId: 0,
        };

        const finish = (immediateDestroy = false) => {
            if (entry.done)
                return;
            entry.done = true;
            if (this._active.get(manager) === entry)
                this._active.delete(manager);

            if (entry.safetyId) {
                GLib.Source.remove(entry.safetyId);
                entry.safetyId = 0;
            }
            for (const id of entry.signals)
                timeline.disconnect(id);
            entry.signals = [];
            for (const [actor, id] of entry.destroyIds) {
                try {
                    actor.disconnect(id);
                } catch {
                    // Actor may already be disposed.
                }
            }
            entry.destroyIds = [];
            timeline.stop();

            if (entry.inEffect) {
                const eff = entry.inEffect;
                entry.inEffect = null;
                try {
                    newActor.remove_effect(eff);
                    newActor.queue_redraw();
                } catch {
                    // Ignore if already destroyed.
                }
            }

            try {
                oldActor.hide();
            } catch {
                // Ignore if already destroyed.
            }

            if (immediateDestroy) {
                try {
                    oldActor.remove_effect(outEffect);
                    delete oldActor._wcTransitioningOut;
                    oldActor.destroy();
                } catch {
                    // Ignore if already destroyed.
                }
            } else {
                // Defer actor destruction out of Mutter's ClutterFrameClock dispatch.
                this._deferDestroy(oldActor, outEffect);
            }

            if (isPrimary)
                this._onTransitionEnd?.(manager);
        };

        entry.finish = finish;
        entry.signals.push(
            timeline.connect('new-frame', () => {
                if (entry.done)
                    return;
                const progress = timeline.get_progress();
                outEffect.setProgress(progress);
                oldActor.queue_redraw();
                if (entry.inEffect) {
                    entry.inEffect.setProgress(progress);
                    newActor.queue_redraw();
                }
            }),
            timeline.connect('completed', () => finish(false)),
        );
        entry.destroyIds.push(
            [oldActor, oldActor.connect('destroy', () => finish(true))],
            [newActor, newActor.connect('destroy', () => {
                entry.inEffect = null;
            })],
        );
        entry.safetyId = GLib.timeout_add_once(GLib.PRIORITY_DEFAULT, duration + 400, () => {
            entry.safetyId = 0;
            finish(false);
        });

        this._active.set(manager, entry);
        oldActor.queue_redraw();
        if (entry.inEffect)
            newActor.queue_redraw();
        timeline.start();
        return true;
    }

    _finishForManager(manager, immediateDestroy = false) {
        const entry = this._active.get(manager);
        if (entry)
            entry.finish(immediateDestroy);
    }

    destroy() {
        for (const entry of [...this._active.values()])
            entry.finish(true);
        this._active.clear();
        for (const id of this._pendingDestroyIds)
            GLib.Source.remove(id);
        this._pendingDestroyIds.clear();
        this._injections.clear();
        this._injections = null;
        this._settings = null;
    }
}
