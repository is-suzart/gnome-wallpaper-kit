import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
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

/**
 * Shared Bocchi Material frosted-glass backdrop for GNOME Shell dialogs & floating surfaces.
 *
 * Uses a real-time Clutter.Clone of `global.window_group` blurred in ACTOR mode inside an
 * SDF-clipped rounded container (RoundedClipEffect), so the glass matches Quick Settings /
 * Blur my Shell with zero square blur leaks outside `border-radius` and crisp unblurred text.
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

        this._clone = new Clutter.Clone({
            reactive: false,
            source: null,
        });
        this._blurBox.add_child(this._clone);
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

    // Keep the surface tint while its parent is moving/scaling a desktop clone.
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
            if (this._clone.source !== global.window_group)
                this._clone.set_source(global.window_group);
            this._blur.enabled = true;
            this._backdropLayer.visible = true;
            this._scheduleSync();
        } else {
            this._backdropLayer.visible = false;
            this._blur.enabled = false;
            if (this._clone.source !== null)
                this._clone.set_source(null);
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
        this._clipEffect.radius = Math.max(0, this._radius - inset);
        this._backdrop.set_position(Math.round(stageX - hostX) + inset, Math.round(stageY - hostY) + inset);
        this._backdrop.set_size(bw, bh);

        // Expand blurBox by BLUR_BLEED on all sides to avoid dark vignette along glass edges.
        this._blurBox.set_position(-BLUR_BLEED, -BLUR_BLEED);
        this._blurBox.set_size(bw + BLUR_BLEED * 2, bh + BLUR_BLEED * 2);

        const [stageW, stageH] = global.stage.get_size();
        this._clone.set_size(stageW, stageH);
        this._clone.set_position(Math.round(-(stageX + inset) + BLUR_BLEED), Math.round(-(stageY + inset) + BLUR_BLEED));
    }

    applyPalette(pal) {
        this._palette = pal;
        if (!pal || this._destroyed)
            return;

        const glass = this._isGlassEnabled();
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
        if (this._clone)
            this._clone.set_source(null);
        if (this._backdropLayer) {
            this._backdropLayer.destroy();
            this._backdropLayer = null;
            this._backdrop = null;
        }
    }
}
