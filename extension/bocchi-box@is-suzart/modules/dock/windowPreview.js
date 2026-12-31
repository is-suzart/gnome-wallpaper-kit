import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Pango from 'gi://Pango';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {GlassSurface} from '../../bento/glassSurface.js';
import {applyRoundedMediaClip} from '../../bento/roundedMedia.js';
import {bindTactileButton} from '../../bento/tactile.js';
import {hexToRgbaCss} from '../../palette.js';

const THUMB_W = 186;
const THUMB_H = 110;
const MAX_PREVIEWS = 4;
const SHOW_DELAY_MS = 180;
const HIDE_DELAY_MS = 190;
const POP_OFFSET = 10;

function animationsEnabled() {
    try {
        return St.Settings.get().enable_animations !== false;
    } catch {
        return true;
    }
}

export class WindowPreviewPopover {
    constructor({palette, onVisibilityChanged}) {
        this._palette = palette;
        this._onVisibilityChanged = onVisibilityChanged;
        this._visible = false;
        this._hovered = false;
        this._currentKey = null;
        this._showTimerId = 0;
        this._hideTimerId = 0;
        this._clones = [];
        this._glass = null;

        this._root = new St.Widget({
            layout_manager: new Clutter.BinLayout(),
            style_class: 'bd-preview-root',
            reactive: true,
            track_hover: true,
            visible: false,
        });
        this._root.connect('notify::hover', () => {
            this._hovered = this._root.hover;
            if (this._hovered)
                this._cancelHide();
            else
                this.scheduleHide();
        });

        Main.uiGroup.add_child(this._root);
    }

    get isVisible() {
        return this._visible;
    }

    get isHovered() {
        return this._hovered;
    }

    applyPalette(pal) {
        this._palette = pal;
        if (this._glass)
            this._glass.applyPalette(pal);
    }

    scheduleShow(params) {
        this._cancelHide();
        this._cancelShow();
        const delay = this._visible ? 40 : SHOW_DELAY_MS;
        this._showTimerId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, delay, () => {
            this._showTimerId = 0;
            this._showNow(params);
            return GLib.SOURCE_REMOVE;
        });
    }

    scheduleHide() {
        this._cancelShow();
        if (!this._visible || this._hideTimerId)
            return;
        this._hideTimerId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, HIDE_DELAY_MS, () => {
            this._hideTimerId = 0;
            if (!this._hovered)
                this.hideNow();
            return GLib.SOURCE_REMOVE;
        });
    }

    hideNow() {
        this._cancelShow();
        this._cancelHide();
        this._clearContent();
        if (!this._visible)
            return;
        this._visible = false;
        this._hovered = false;
        this._currentKey = null;
        this._root.remove_all_transitions();
        this._root.visible = false;
        this._onVisibilityChanged?.(false);
    }

    _cancelShow() {
        if (this._showTimerId) {
            GLib.Source.remove(this._showTimerId);
            this._showTimerId = 0;
        }
    }

    _cancelHide() {
        if (this._hideTimerId) {
            GLib.Source.remove(this._hideTimerId);
            this._hideTimerId = 0;
        }
    }

    _clearContent() {
        for (const clone of this._clones) {
            try {
                clone.set_source(null);
            } catch {
                /* Already disposed. */
            }
        }
        this._clones = [];
        if (this._glass) {
            this._glass.destroy();
            this._glass = null;
        }
        this._root.destroy_all_children();
    }

    _showNow({anchor, position, monitor, title, subtitle, app, windows, showPreviews}) {
        if (!anchor || !anchor.get_stage() || !monitor)
            return;

        this._clearContent();
        const pal = this._palette;
        const activeWindows = Array.isArray(windows)
            ? windows.filter(w => w && !w.is_skip_taskbar?.() && !w.skip_taskbar)
            : [];
        const usePreviews = Boolean(showPreviews && app && activeWindows.length > 0);
        const radius = usePreviews ? 16 : 12;

        let surface;
        if (usePreviews) {
            surface = this._buildPreviewSurface(app, activeWindows, position, pal);
        } else {
            surface = this._buildTooltipSurface(title, subtitle, pal);
        }

        this._root.add_child(surface);
        this._glass = new GlassSurface({
            surface,
            host: this._root,
            radius,
            blurRadius: 30,
            alphaDark: 0.72,
            alphaOled: 0.84,
            alphaLight: 0.88,
        });
        this._glass.applyPalette(pal);

        // Reinforce subtle OKLCH accent rim to match Bocchi Dock & Floating Island
        if (pal) {
            const border = hexToRgbaCss(pal.accent, pal.light ? 0.36 : 0.34);
            const cur = surface.get_style() || '';
            surface.set_style(`${cur} border: 1px solid ${border};`);
        }

        this._root.opacity = 0;
        this._root.visible = true;
        this._visible = true;
        this._currentKey = app?.get_id() || title;

        // Place relative to anchor after preferred size is known
        const [, natW] = this._root.get_preferred_width(-1);
        const [, natH] = this._root.get_preferred_height(natW);
        const [ax, ay] = anchor.get_transformed_position();
        const [aw, ah] = anchor.get_transformed_size();

        let x = 0;
        let y = 0;
        let slideX = 0;
        let slideY = 0;
        if (position === 'left') {
            x = Math.round(ax + aw + POP_OFFSET);
            y = Math.round(ay + (ah - natH) / 2);
            slideX = -8;
        } else if (position === 'right') {
            x = Math.round(ax - natW - POP_OFFSET);
            y = Math.round(ay + (ah - natH) / 2);
            slideX = 8;
        } else {
            x = Math.round(ax + (aw - natW) / 2);
            y = Math.round(ay - natH - POP_OFFSET);
            slideY = 8;
        }

        const pad = 10;
        x = Math.max(monitor.x + pad, Math.min(x, monitor.x + monitor.width - natW - pad));
        y = Math.max(monitor.y + pad, Math.min(y, monitor.y + monitor.height - natH - pad));
        this._root.set_position(x, y);
        this._glass.setActive(true);
        this._glass.syncGeometry();

        if (animationsEnabled()) {
            this._root.translation_x = slideX;
            this._root.translation_y = slideY;
            this._root.ease({
                opacity: 255,
                translation_x: 0,
                translation_y: 0,
                duration: 140,
                mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                onComplete: () => this._glass?.syncGeometry(),
            });
        } else {
            this._root.opacity = 255;
            this._root.translation_x = 0;
            this._root.translation_y = 0;
        }

        this._onVisibilityChanged?.(true);
    }

    _buildTooltipSurface(title, subtitle, pal) {
        const box = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            style_class: 'bd-tooltip-surface',
            reactive: false,
        });
        const tLbl = new St.Label({
            text: title || '',
            style_class: 'bd-tooltip-title',
            x_align: Clutter.ActorAlign.CENTER,
        });
        if (pal)
            tLbl.set_style(`color: ${pal.fg};`);
        box.add_child(tLbl);

        if (subtitle && subtitle !== title) {
            const sLbl = new St.Label({
                text: subtitle,
                style_class: 'bd-tooltip-sub',
                x_align: Clutter.ActorAlign.CENTER,
            });
            sLbl.clutter_text.ellipsize = Pango.EllipsizeMode.END;
            if (pal)
                sLbl.set_style(`color: ${pal.muted};`);
            box.add_child(sLbl);
        }
        return box;
    }

    _buildPreviewSurface(app, windows, position, pal) {
        const surface = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            style_class: 'bd-preview-surface',
            reactive: true,
        });

        // Header: app name + window count pill
        const header = new St.BoxLayout({
            style_class: 'bd-preview-header',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        const appName = new St.Label({
            text: app.get_name() || 'Aplicativo',
            style_class: 'bd-preview-app',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        appName.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        if (pal)
            appName.set_style(`color: ${pal.fg};`);
        header.add_child(appName);

        if (windows.length > 1) {
            const badge = new St.Label({
                text: String(windows.length),
                style_class: 'bd-preview-count',
                y_align: Clutter.ActorAlign.CENTER,
            });
            if (pal) {
                badge.set_style(
                    `background-color: ${hexToRgbaCss(pal.accent, 0.22)}; color: ${pal.accent};`
                );
            }
            header.add_child(badge);
        }
        surface.add_child(header);

        const vertical = position === 'left' || position === 'right';
        const grid = new St.BoxLayout({
            orientation: vertical ? Clutter.Orientation.VERTICAL : Clutter.Orientation.HORIZONTAL,
            style_class: vertical ? 'bd-preview-grid-v' : 'bd-preview-grid-h',
        });

        const shown = windows.slice(0, MAX_PREVIEWS);
        for (const win of shown)
            grid.add_child(this._buildWindowCard(app, win, pal));

        surface.add_child(grid);
        return surface;
    }

    _buildWindowCard(app, win, pal) {
        const card = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            style_class: 'bd-preview-card',
            reactive: true,
            track_hover: true,
            width: THUMB_W + 12,
        });

        const styleCard = () => {
            if (!pal)
                return;
            const bg = card.hover
                ? hexToRgbaCss(pal.accent, pal.light ? 0.16 : 0.16)
                : hexToRgbaCss(pal.fg, pal.light ? 0.05 : 0.055);
            const border = card.hover
                ? hexToRgbaCss(pal.accent, 0.34)
                : 'transparent';
            card.set_style(`background-color: ${bg}; border: 1px solid ${border};`);
        };
        card.connect('notify::hover', styleCard);
        styleCard();

        // Clickable thumbnail frame
        const hitBtn = new St.Button({
            can_focus: true,
            x_expand: true,
            style: 'padding: 0; margin: 0; background-color: transparent; border: none;',
        });
        hitBtn.connect('clicked', () => {
            try {
                if (Main.overview.visible)
                    Main.overview.hide();
                Main.activateWindow(win);
            } catch {
                /* Window may have closed. */
            }
            this.hideNow();
        });

        const frame = new St.Bin({
            style_class: 'bd-preview-frame',
            width: THUMB_W,
            height: THUMB_H,
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
            clip_to_allocation: true,
        });
        applyRoundedMediaClip(frame, 9);
        if (pal) {
            frame.set_style(
                `background-color: ${hexToRgbaCss(pal.deep || pal.surface, pal.light ? 0.45 : 0.72)}; ` +
                `border: 1px solid ${hexToRgbaCss(pal.fg, 0.08)};`
            );
        }

        const comp = win.get_compositor_private();
        const cw = comp?.width ?? 0;
        const ch = comp?.height ?? 0;
        if (comp && cw > 0 && ch > 0 && !win.minimized) {
            const scale = Math.min(THUMB_W / cw, THUMB_H / ch);
            const clone = new Clutter.Clone({
                source: comp,
                width: Math.max(1, Math.round(cw * scale)),
                height: Math.max(1, Math.round(ch * scale)),
                reactive: false,
            });
            this._clones.push(clone);
            frame.set_child(clone);
        } else {
            const fb = new St.BoxLayout({
                orientation: Clutter.Orientation.VERTICAL,
                style_class: 'bd-preview-fallback',
                x_align: Clutter.ActorAlign.CENTER,
                y_align: Clutter.ActorAlign.CENTER,
            });
            fb.add_child(app.create_icon_texture(36));
            const lbl = new St.Label({
                text: win.minimized ? 'Minimizada' : (app.get_name() || ''),
                style_class: 'bd-preview-fallback-lbl',
                x_align: Clutter.ActorAlign.CENTER,
            });
            if (pal)
                lbl.set_style(`color: ${pal.muted};`);
            fb.add_child(lbl);
            frame.set_child(fb);
        }
        hitBtn.set_child(frame);
        card.add_child(hitBtn);

        // Footer row: title + close button
        const meta = new St.BoxLayout({
            style_class: 'bd-preview-meta',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        const winTitle = new St.Label({
            text: (win.get_title() || app.get_name() || 'Janela').trim(),
            style_class: 'bd-preview-win-title',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        winTitle.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        if (pal)
            winTitle.set_style(`color: ${pal.fg};`);
        meta.add_child(winTitle);

        const closeBtn = bindTactileButton(new St.Button({
            style_class: 'bd-preview-close',
            can_focus: true,
            accessible_name: 'Fechar janela',
            child: new St.Icon({icon_name: 'window-close-symbolic', icon_size: 11}),
        }), {hoverScale: 1.12, pressScale: 0.88});
        const styleClose = () => {
            if (!pal)
                return;
            const bg = closeBtn.hover ? hexToRgbaCss(pal.fg, 0.16) : 'transparent';
            const fg = closeBtn.hover ? pal.fg : hexToRgbaCss(pal.muted, 0.78);
            closeBtn.set_style(`background-color: ${bg}; color: ${fg};`);
        };
        closeBtn.connect('notify::hover', styleClose);
        styleClose();
        closeBtn.connect('clicked', () => {
            try {
                win.delete(global.get_current_time());
            } catch {
                /* Already closed. */
            }
            this.hideNow();
        });
        meta.add_child(closeBtn);
        card.add_child(meta);

        return card;
    }

    destroy() {
        this.hideNow();
        if (this._root) {
            this._root.destroy();
            this._root = null;
        }
    }
}
