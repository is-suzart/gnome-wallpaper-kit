import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Mtk from 'gi://Mtk';
import Shell from 'gi://Shell';
import St from 'gi://St';

import {RoundedClipEffect} from './roundedClip.js';
import {hexToRgbaCss} from '../palette.js';

const BLUR_BLEED = 28;
const STYLE_PATH = GLib.build_filenamev([
    GLib.get_user_config_dir(),
    'wallpaper-carousel',
    'style.json',
]);

const EXT_TAG = (import.meta.url.match(/\/extensions\/([^/]+)\//)?.[1] ?? 'shared')
    .replace(/[^A-Za-z0-9]/g, '_');

// Mutter 48+ uses Cogl.Framebuffer.prototype.blit; older builds use Cogl.blit_framebuffer.
const blitFramebuffer = Cogl.Framebuffer.prototype.blit
    ? (source, ...args) => source.blit(...args)
    : Cogl.blit_framebuffer;

const SHARED_BOX = new Clutter.ActorBox();

function readSurfaceMode() {
    try {
        if (!GLib.file_test(STYLE_PATH, GLib.FileTest.IS_REGULAR))
            return 'glass';
        const [ok, bytes] = GLib.file_get_contents(STYLE_PATH);
        if (!ok)
            return 'glass';
        const data = JSON.parse(new TextDecoder().decode(bytes));
        const mode = data?.surface;
        if (mode === 'solid' || mode === 'oled' || mode === 'glass')
            return mode;
        if (data?.polarity === 'oled')
            return 'oled';
    } catch {
        // Fall back to glass.
    }
    return 'glass';
}

function captureRectsForClip(paintContext, view, srcX, srcY, copyW, copyH, forceFull) {
    const full = {x: srcX, y: srcY, width: copyW, height: copyH};
    if (forceFull)
        return [full];
    const damage = paintContext.get_redraw_clip?.();
    if (!damage || !view)
        return [full];

    const layout = view.layout;
    const scale = view.get_scale();
    const inset = Number.isInteger(scale) ? 0 : 1;
    const start = (logical, limit) => Math.floor(logical * scale) <= limit
        ? limit : Math.ceil((logical + inset) * scale);
    const end = (logical, limit) => Math.ceil(logical * scale) >= limit
        ? limit : Math.floor((logical - inset) * scale);

    const rects = [];
    const iter = new Mtk.RegionIterator();
    for (iter.init(damage); !iter.at_end(); iter.next()) {
        const r = iter.rectangle;
        const x1 = start(r.x - layout.x, srcX);
        const y1 = start(r.y - layout.y, srcY);
        const x2 = end(r.x + r.width - layout.x, srcX + copyW);
        const y2 = end(r.y + r.height - layout.y, srcY + copyH);
        if (x2 > x1 && y2 > y1)
            rects.push({x: x1, y: y1, width: x2 - x1, height: y2 - y1});
    }
    return rects;
}

/**
 * Captures the live stage framebuffer behind `blurBox` using a direct GPU blit
 * (never cloning `global.window_group`, which corrupts Mutter's MetaWindowGroup
 * culling and causes Solitaire-trail ghosting on shadow-buffered Intel GPUs).
 */
const BackdropCaptureEffect = GObject.registerClass({
    GTypeName: `BocchiBackdropCapture_${EXT_TAG}`,
}, class BackdropCaptureEffect extends Clutter.Effect {
    _init(blurBox) {
        super._init();
        this._blurBox = blurBox;
        this._targets = new Map();
        this._activeTarget = null;
    }

    get activeTarget() {
        return this._activeTarget;
    }

    invalidate() {
        for (const t of this._targets.values()) {
            t.valid = false;
            t.lastKey = '';
        }
    }

    release() {
        this._activeTarget = null;
        this._targets.clear();
    }

    _ensureTarget(key, width, height, srcFb) {
        const context = srcFb.get_context();
        const cached = this._targets.get(key);
        if (cached && cached.context === context &&
            cached.width === width && cached.height === height) {
            return cached;
        }
        const texture = Cogl.Texture2D.new_with_size(context, width, height);
        texture.set_components(Cogl.TextureComponents.RGBA);
        texture.allocate();

        const framebuffer = Cogl.Offscreen.new_with_texture(texture);
        framebuffer.allocate();
        framebuffer.clear4f(Cogl.BufferBit.COLOR, 0, 0, 0, 0);

        const pipeline = Cogl.Pipeline.new(context);
        pipeline.set_layer_texture(0, texture);
        pipeline.set_layer_filters(
            0,
            Cogl.PipelineFilter.LINEAR,
            Cogl.PipelineFilter.LINEAR
        );
        pipeline.set_layer_wrap_mode(0, Cogl.PipelineWrapMode.CLAMP_TO_EDGE);

        const target = {
            texture,
            framebuffer,
            pipeline,
            context,
            width,
            height,
            valid: false,
            lastKey: '',
            u1: 0,
            v1: 0,
            u2: 1,
            v2: 1,
        };
        this._targets.set(key, target);
        return target;
    }

    vfunc_paint_node(node, paintContext, _flags) {
        const actor = this.get_actor();
        const blurBox = this._blurBox;
        if (!actor || !blurBox)
            return;

        try {
            const srcFb = paintContext.get_framebuffer?.();
            if (srcFb) {
                const fbW = srcFb.get_width();
                const fbH = srcFb.get_height();
                if (fbW > 0 && fbH > 0) {
                    const view = paintContext.get_stage_view?.() ?? null;
                    const scale = view ? view.get_scale() : 1.0;
                    const offX = view ? view.layout.x : 0;
                    const offY = view ? view.layout.y : 0;

                    const [ax, ay] = blurBox.get_transformed_position();
                    const [aw, ah] = blurBox.get_transformed_size();
                    if (Number.isFinite(ax) && Number.isFinite(ay) && aw > 0 && ah > 0) {
                        const minX = Math.floor((ax - offX) * scale);
                        const minY = Math.floor((ay - offY) * scale);
                        const maxX = Math.ceil((ax + aw - offX) * scale);
                        const maxY = Math.ceil((ay + ah - offY) * scale);

                        const srcX = Math.max(0, Math.min(fbW, minX));
                        const srcY = Math.max(0, Math.min(fbH, minY));
                        const srcX2 = Math.max(0, Math.min(fbW, maxX));
                        const srcY2 = Math.max(0, Math.min(fbH, maxY));
                        const copyW = srcX2 - srcX;
                        const copyH = srcY2 - srcY;

                        if (copyW > 0 && copyH > 0) {
                            const target = this._ensureTarget(view ?? 'default', copyW, copyH, srcFb);
                            const geomKey = `${srcX},${srcY},${copyW},${copyH}`;
                            if (geomKey !== target.lastKey) {
                                target.lastKey = geomKey;
                                target.valid = false;
                            }

                            const rects = captureRectsForClip(
                                paintContext, view, srcX, srcY, copyW, copyH, !target.valid
                            );
                            for (const r of rects) {
                                if (r.width <= 0 || r.height <= 0)
                                    continue;
                                blitFramebuffer(
                                    srcFb,
                                    target.framebuffer,
                                    r.x,
                                    r.y,
                                    r.x - srcX,
                                    r.y - srcY,
                                    r.width,
                                    r.height
                                );
                            }
                            if (rects.length > 0)
                                target.valid = true;

                            // Map out-of-monitor bleed via CLAMP_TO_EDGE to avoid dark edge vignettes.
                            target.u1 = (minX - srcX) / copyW;
                            target.v1 = (minY - srcY) / copyH;
                            target.u2 = (maxX - srcX) / copyW;
                            target.v2 = (maxY - srcY) / copyH;
                            this._activeTarget = target;
                        }
                    }
                }
            }
        } catch (error) {
            console.warn(`Bocchi GlassSurface (capture): ${error.message}`);
        }

        node.add_child(new Clutter.ActorNode(actor, -1));
    }

    vfunc_set_actor(actor) {
        if (!actor)
            this.release();
        super.vfunc_set_actor(actor);
    }
});

/**
 * Paints the captured stage backdrop texture inside `_blurBox` so `Shell.BlurEffect(ACTOR)`
 * blurs it and `RoundedClipEffect` clips it cleanly to `border-radius`.
 */
const BackdropPaintEffect = GObject.registerClass({
    GTypeName: `BocchiBackdropPaint_${EXT_TAG}`,
}, class BackdropPaintEffect extends Clutter.Effect {
    _init(captureEffect) {
        super._init();
        this._capture = captureEffect;
    }

    vfunc_paint_node(node, _paintContext, _flags) {
        const actor = this.get_actor();
        const target = this._capture?.activeTarget;
        if (!actor || !target || !target.valid || !target.pipeline)
            return;

        const w = actor.width;
        const h = actor.height;
        if (!(w > 0 && h > 0))
            return;

        const texNode = new Clutter.PipelineNode(target.pipeline);
        SHARED_BOX.init(0, 0, w, h);
        texNode.add_texture_rectangle(SHARED_BOX, target.u1, target.v1, target.u2, target.v2);
        node.add_child(texNode);
    }
});

/**
 * Shared Bocchi Material frosted-glass backdrop for GNOME Shell dialogs & floating surfaces.
 *
 * Captures the live stage framebuffer directly behind the surface (without cloning
 * `global.window_group`), blurs it in ACTOR mode, and clips it with an SDF rounded-corner
 * shader (`RoundedClipEffect`) so there are zero square corner leaks and zero Mutter culling trails.
 */
export class GlassSurface {
    constructor({
        surface,
        host,
        radius = 20,
        blurRadius = 38,
        alphaDark = 0.56,
        alphaOled = 0.72,
        alphaLight = 0.80,
    }) {
        this._surface = surface;
        this._host = host;
        this._radius = radius;
        this._blurRadius = blurRadius;
        this._alphaDark = alphaDark;
        this._alphaOled = alphaOled;
        this._alphaLight = alphaLight;
        this._palette = null;
        this._active = false;
        this._suppressed = false;
        this._destroyed = false;
        this._syncIdleId = 0;
        this._styleTimerId = 0;
        this._surfaceMode = readSurfaceMode();

        this._clipEffect = new RoundedClipEffect(radius);
        this._backdropLayer = new Clutter.Actor({
            layout_manager: new Clutter.FixedLayout(),
            reactive: false,
            x_expand: true,
            y_expand: true,
            x_align: Clutter.ActorAlign.FILL,
            y_align: Clutter.ActorAlign.FILL,
            visible: false,
        });
        this._backdrop = new St.Widget({
            reactive: false,
            clip_to_allocation: true,
        });
        this._backdrop.add_effect_with_name('bocchi-glass-clip', this._clipEffect);

        this._blurBox = new Clutter.Actor({
            reactive: false,
            clip_to_allocation: true,
        });
        this._blur = new Shell.BlurEffect({
            mode: Shell.BlurMode.ACTOR,
            radius: blurRadius,
            brightness: 0.92,
        });
        this._blurBox.add_effect_with_name('bocchi-glass-blur', this._blur);

        this._captureEffect = new BackdropCaptureEffect(this._blurBox);
        this._backdropLayer.add_effect_with_name('bocchi-glass-capture', this._captureEffect);

        this._paintSurface = new Clutter.Actor({
            reactive: false,
        });
        this._paintEffect = new BackdropPaintEffect(this._captureEffect);
        this._paintSurface.add_effect_with_name('bocchi-glass-paint', this._paintEffect);

        this._blurBox.add_child(this._paintSurface);
        this._backdrop.add_child(this._blurBox);
        this._backdropLayer.add_child(this._backdrop);

        if (this._host)
            this._host.insert_child_below(this._backdropLayer, this._surface);

        this._allocId = this._surface.connect('notify::allocation', () => this._scheduleSync());
        this._mapId = this._surface.connect('notify::mapped', () => this._onMappedChanged());
        this._stSettings = St.Settings.get();
        this._hcId = this._stSettings.connect('notify::high-contrast', () => this.applyPalette(this._palette));

        this._styleMonitor = null;
        this._styleMonId = 0;
        try {
            const cfgDir = GLib.path_get_dirname(STYLE_PATH);
            if (GLib.file_test(cfgDir, GLib.FileTest.IS_DIR)) {
                this._styleMonitor = Gio.File.new_for_path(cfgDir).monitor_directory(
                    Gio.FileMonitorFlags.WATCH_MOVES, null
                );
                this._styleMonId = this._styleMonitor.connect('changed', (_m, file) => {
                    if (file && file.get_basename() !== 'style.json')
                        return;
                    this._scheduleStyleReload();
                });
            }
        } catch {
            // Optional live style.json monitoring.
        }
    }

    _scheduleStyleReload() {
        if (this._styleTimerId || this._destroyed)
            return;
        this._styleTimerId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 180, () => {
            this._styleTimerId = 0;
            if (this._destroyed)
                return GLib.SOURCE_REMOVE;
            const next = readSurfaceMode();
            if (next !== this._surfaceMode) {
                this._surfaceMode = next;
                this.applyPalette(this._palette);
            }
            return GLib.SOURCE_REMOVE;
        });
    }

    _isGlassEnabled() {
        if (this._suppressed || this._stSettings.high_contrast)
            return false;
        return this._surfaceMode !== 'solid';
    }

    _onMappedChanged() {
        if (this._destroyed)
            return;
        const mapped = this._surface.mapped;
        this.setActive(mapped);
    }

    // Keep the surface tint while its parent is moving/scaling.
    setSuppressed(suppressed) {
        this._suppressed = Boolean(suppressed);
        this.setActive(this._active);
    }

    setActive(active) {
        if (this._destroyed)
            return;
        this._active = Boolean(active);
        const showGlass = this._active && this._isGlassEnabled();
        if (showGlass) {
            this._captureEffect.invalidate();
            this._blur.enabled = true;
            this._backdropLayer.visible = true;
            this._scheduleSync();
        } else {
            this._backdropLayer.visible = false;
            this._blur.enabled = false;
            this._captureEffect.release();
        }
    }

    _scheduleSync() {
        if (this._destroyed || !this._active || !this._isGlassEnabled())
            return;
        if (this._syncIdleId)
            return;
        this._syncIdleId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._syncIdleId = 0;
            if (!this._destroyed)
                this.syncGeometry();
            return GLib.SOURCE_REMOVE;
        });
    }

    syncGeometry() {
        if (this._destroyed || !this._surface || !this._backdropLayer.visible)
            return;
        const box = this._surface.get_allocation_box();
        const w = Math.round(box.get_width());
        const h = Math.round(box.get_height());
        if (!(w > 0 && h > 0))
            return;

        const [stageX, stageY] = this._surface.get_transformed_position();
        const [hostX, hostY] = this._host ? this._host.get_transformed_position() : [0, 0];
        if (!Number.isFinite(stageX) || !Number.isFinite(stageY))
            return;

        // Inset backdrop by 1px so blurred pixels never peek past thin 1-1.5px CSS borders.
        const inset = (w > 4 && h > 4) ? 1 : 0;
        const bw = w - inset * 2;
        const bh = h - inset * 2;
        const blurW = bw + BLUR_BLEED * 2;
        const blurH = bh + BLUR_BLEED * 2;

        this._clipEffect.radius = Math.max(0, this._radius - inset);
        this._backdrop.set_position(Math.round(stageX - hostX) + inset, Math.round(stageY - hostY) + inset);
        this._backdrop.set_size(bw, bh);

        // Expand blurBox by BLUR_BLEED on all sides to avoid dark vignette along glass edges.
        this._blurBox.set_position(-BLUR_BLEED, -BLUR_BLEED);
        this._blurBox.set_size(blurW, blurH);
        this._paintSurface.set_position(0, 0);
        this._paintSurface.set_size(blurW, blurH);
        this._captureEffect.invalidate();
        this._backdropLayer.queue_redraw();
    }

    applyPalette(pal) {
        this._palette = pal;
        if (!pal || this._destroyed)
            return;

        const glass = this._surfaceMode !== 'solid' && !this._stSettings.high_contrast;
        const border = hexToRgbaCss(pal.fg, pal.light ? 0.14 : 0.14);
        let bg;
        if (!glass) {
            bg = pal.surface;
        } else if (pal.light) {
            bg = hexToRgbaCss(pal.surface, this._alphaLight);
        } else if (this._surfaceMode === 'oled') {
            bg = hexToRgbaCss(pal.deep || pal.surface, this._alphaOled);
        } else {
            bg = hexToRgbaCss(pal.surface, this._alphaDark);
        }

        this._surface.set_style(
            `background-color: ${bg}; border: 1px solid ${border}; border-radius: ${this._radius}px;`
        );
        this._blur.radius = this._surfaceMode === 'oled' ? Math.max(24, this._blurRadius - 6) : this._blurRadius;
        this._blur.brightness = pal.light ? 1.0 : (this._surfaceMode === 'oled' ? 0.80 : 0.92);
        this.setActive(this._surface.mapped || this._active);
    }

    destroy() {
        if (this._destroyed)
            return;
        this._destroyed = true;
        if (this._syncIdleId) {
            GLib.Source.remove(this._syncIdleId);
            this._syncIdleId = 0;
        }
        if (this._styleTimerId) {
            GLib.Source.remove(this._styleTimerId);
            this._styleTimerId = 0;
        }
        if (this._styleMonitor) {
            if (this._styleMonId)
                this._styleMonitor.disconnect(this._styleMonId);
            this._styleMonitor.cancel();
            this._styleMonitor = null;
        }
        if (this._allocId && this._surface) {
            this._surface.disconnect(this._allocId);
            this._allocId = 0;
        }
        if (this._mapId && this._surface) {
            this._surface.disconnect(this._mapId);
            this._mapId = 0;
        }
        if (this._hcId && this._stSettings) {
            this._stSettings.disconnect(this._hcId);
            this._hcId = 0;
        }
        this._captureEffect?.release();
        if (this._backdropLayer) {
            this._backdropLayer.destroy();
            this._backdropLayer = null;
            this._backdrop = null;
            this._blurBox = null;
            this._paintSurface = null;
        }
    }
}
