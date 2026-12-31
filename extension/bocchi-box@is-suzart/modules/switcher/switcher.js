import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import Pango from 'gi://Pango';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as SwitcherPopup from 'resource:///org/gnome/shell/ui/switcherPopup.js';

import {GlassSurface} from '../../bento/glassSurface.js';
import {applyRoundedMediaClip} from '../../bento/roundedMedia.js';
import {TabIndicator} from '../../bento/tabIndicator.js';
import {hexToRgbaCss, PaletteWatcher} from '../../palette.js';

const PREVIEW_CARD_W = 428;
const PREVIEW_W = 400;
const PREVIEW_H = 212;
const DOCK_ICON_SIZE = 44;
const POP_IN_MS = 140;

function getWindows(workspace) {
    const windows = global.display.get_tab_list(Meta.TabList.NORMAL_ALL, workspace);
    return windows
        .map(w => (w.is_attached_dialog() ? w.get_transient_for() : w))
        .filter((w, i, a) => w && !w.is_skip_taskbar?.() && !w.skip_taskbar && a.indexOf(w) === i);
}

function animationsEnabled() {
    try {
        return St.Settings.get().enable_animations !== false;
    } catch {
        return true;
    }
}

function appForWindow(win) {
    return Shell.WindowTracker.get_default().get_window_app(win);
}

function appKeyForWindow(win) {
    const app = appForWindow(win);
    return app?.get_id() || win.get_wm_class() || String(win.get_id());
}

function workspaceBadgeText(win) {
    const ws = win.get_workspace();
    if (!ws)
        return 'Todas';
    return `WS ${ws.index() + 1}`;
}

const GlassBentoList = GObject.registerClass({
    Signals: {
        'item-activated': {param_types: [GObject.TYPE_INT]},
        'item-entered': {param_types: [GObject.TYPE_INT]},
        'item-removed': {param_types: [GObject.TYPE_INT]},
    },
}, class GlassBentoList extends St.BoxLayout {
    _init(windows, palette) {
        super._init({
            orientation: Clutter.Orientation.VERTICAL,
            style_class: 'bs-root',
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
        });

        this._palette = palette;
        this._windows = [...windows];
        this._items = []; // {win, btn, iconWrap, dots, appKey, unmanagedId}
        this._selectedIndex = -1;
        this._previewClone = null;
        this._hasHighlightedOnce = false;

        this._buildPreviewCard();
        this._buildDockCard();
        this._applyPalette(palette);

        this.connect('destroy', () => this._cleanup());
    }

    get windows() {
        return this._windows;
    }

    _buildPreviewCard() {
        this._previewHost = new St.Widget({
            layout_manager: new Clutter.BinLayout(),
            style_class: 'bs-glass-host',
            x_align: Clutter.ActorAlign.CENTER,
        });

        this._previewSurface = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            style_class: 'bs-preview-card',
            width: PREVIEW_CARD_W,
        });

        // Rounded live preview container
        this._previewFrame = new St.Bin({
            style_class: 'bs-preview-frame',
            width: PREVIEW_W,
            height: PREVIEW_H,
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
            clip_to_allocation: true,
        });
        applyRoundedMediaClip(this._previewFrame, 14);
        this._previewSurface.add_child(this._previewFrame);

        // Metadata row below live preview
        const metaRow = new St.BoxLayout({
            style_class: 'bs-preview-meta',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._metaIconBin = new St.Bin({
            style_class: 'bs-meta-icon',
            width: 28,
            height: 28,
            y_align: Clutter.ActorAlign.CENTER,
        });
        metaRow.add_child(this._metaIconBin);

        const textCol = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            style_class: 'bs-meta-text',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._appLabel = new St.Label({text: '', style_class: 'bs-app-name'});
        this._appLabel.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        this._titleLabel = new St.Label({text: '', style_class: 'bs-win-title'});
        this._titleLabel.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        textCol.add_child(this._appLabel);
        textCol.add_child(this._titleLabel);
        metaRow.add_child(textCol);

        this._wsBadge = new St.Label({
            text: 'WS 1',
            style_class: 'bs-ws-badge',
            y_align: Clutter.ActorAlign.CENTER,
        });
        metaRow.add_child(this._wsBadge);

        this._closeBtn = new St.Button({
            style_class: 'bs-close-btn',
            can_focus: false,
            accessible_name: 'Fechar janela (W)',
            y_align: Clutter.ActorAlign.CENTER,
            child: new St.Icon({icon_name: 'window-close-symbolic', icon_size: 13}),
        });
        this._closeBtn.connect('clicked', () => {
            const win = this._windows[this._selectedIndex];
            if (win)
                win.delete(global.get_current_time());
        });
        metaRow.add_child(this._closeBtn);

        this._previewSurface.add_child(metaRow);
        this._previewHost.add_child(this._previewSurface);

        this._previewGlass = new GlassSurface({
            surface: this._previewSurface,
            host: this._previewHost,
            radius: 22,
            blurRadius: 36,
            alphaDark: 0.62,
            alphaOled: 0.76,
            alphaLight: 0.84,
        });

        this.add_child(this._previewHost);
    }

    _buildDockCard() {
        this._dockHost = new St.Widget({
            layout_manager: new Clutter.BinLayout(),
            style_class: 'bs-glass-host',
            x_align: Clutter.ActorAlign.CENTER,
        });

        this._dockSurface = new St.BoxLayout({
            style_class: 'bs-dock-card',
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
        });

        this._dockRow = new St.BoxLayout({
            style_class: 'bs-dock-row',
            y_align: Clutter.ActorAlign.CENTER,
        });

        this._indicator = new TabIndicator(this._dockRow);

        const monitor = Main.layoutManager.currentMonitor ?? Main.layoutManager.primaryMonitor;
        const maxDockW = Math.max(420, Math.min(820, (monitor?.width ?? 1280) - 96));
        this._dockScroll = new St.ScrollView({
            style_class: 'bs-dock-scroll',
            hscrollbar_policy: St.PolicyType.AUTOMATIC,
            vscrollbar_policy: St.PolicyType.NEVER,
            overlay_scrollbars: true,
        });
        this._dockScroll.set_style(`max-width: ${maxDockW}px;`);
        const scrollContent = new St.BoxLayout({
            y_align: Clutter.ActorAlign.CENTER,
        });
        scrollContent.add_child(this._indicator.actor);
        this._dockScroll.set_child(scrollContent);

        this._dockSurface.add_child(this._dockScroll);
        this._dockHost.add_child(this._dockSurface);

        this._dockGlass = new GlassSurface({
            surface: this._dockSurface,
            host: this._dockHost,
            radius: 22,
            blurRadius: 36,
            alphaDark: 0.62,
            alphaOled: 0.76,
            alphaLight: 0.84,
        });

        // Count windows per app so icons show crisp multi-window dots
        const counts = new Map();
        for (const win of this._windows) {
            const key = appKeyForWindow(win);
            counts.set(key, (counts.get(key) || 0) + 1);
        }

        for (const win of this._windows)
            this._appendDockItem(win, counts.get(appKeyForWindow(win)) || 1);

        this.add_child(this._dockHost);
    }

    _appendDockItem(win, appCount) {
        const app = appForWindow(win);
        const iconTex = app
            ? app.create_icon_texture(DOCK_ICON_SIZE)
            : new St.Icon({icon_name: 'application-x-executable', icon_size: DOCK_ICON_SIZE});

        const iconWrap = new St.Bin({
            style_class: 'bs-dock-icon-wrap',
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
            child: iconTex,
        });
        iconWrap.set_pivot_point(0.5, 0.5);

        const dotsRow = new St.BoxLayout({
            style_class: 'bs-dots-row',
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
        });
        const dotCount = Math.min(3, Math.max(1, appCount));
        const dots = [];
        for (let k = 0; k < dotCount; k++) {
            const dot = new St.Widget({style_class: 'bs-dot'});
            dotsRow.add_child(dot);
            dots.push(dot);
        }

        const inner = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            style_class: 'bs-dock-inner',
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
        });
        inner.add_child(iconWrap);
        inner.add_child(dotsRow);

        const btn = new St.Button({
            style_class: 'bs-dock-btn',
            reactive: true,
            can_focus: false,
            child: inner,
        });

        const entry = {
            win,
            btn,
            iconWrap,
            dots,
            appKey: appKeyForWindow(win),
            unmanagedId: 0,
        };

        btn.connect('clicked', () => {
            const idx = this._items.indexOf(entry);
            if (idx >= 0)
                this.emit('item-activated', idx);
        });
        btn.connect('enter-event', () => {
            const idx = this._items.indexOf(entry);
            if (idx >= 0)
                this.emit('item-entered', idx);
            return Clutter.EVENT_PROPAGATE;
        });
        entry.unmanagedId = win.connect('unmanaged', () => {
            const idx = this._items.indexOf(entry);
            if (idx >= 0)
                this._removeIndex(idx);
        });

        this._items.push(entry);
        this._dockRow.add_child(btn);
    }

    _removeIndex(idx) {
        const entry = this._items[idx];
        if (!entry)
            return;
        if (entry.unmanagedId) {
            entry.win.disconnect(entry.unmanagedId);
            entry.unmanagedId = 0;
        }
        this._items.splice(idx, 1);
        this._windows.splice(idx, 1);
        entry.btn.destroy();
        this.emit('item-removed', idx);
    }

    setGlassActive(active) {
        this._previewGlass?.setActive(active);
        this._dockGlass?.setActive(active);
        if (active) {
            this._previewGlass?.syncGeometry();
            this._dockGlass?.syncGeometry();
            this._indicator?.syncAfterLayout();
        }
    }

    _applyPalette(pal) {
        this._palette = pal;
        if (!pal)
            return;
        this._previewGlass?.applyPalette(pal);
        this._dockGlass?.applyPalette(pal);

        const frameBg = hexToRgbaCss(pal.deep || pal.surface, pal.light ? 0.55 : 0.72);
        const frameBorder = hexToRgbaCss(pal.fg, pal.light ? 0.10 : 0.09);
        this._previewFrame?.set_style(
            `background-color: ${frameBg}; border: 1px solid ${frameBorder};`
        );

        this._appLabel?.set_style(`color: ${pal.fg};`);
        this._titleLabel?.set_style(`color: ${pal.muted};`);
        this._wsBadge?.set_style(
            `background-color: ${hexToRgbaCss(pal.accent, pal.light ? 0.24 : 0.22)}; ` +
            `color: ${pal.accent};`
        );
        this._closeBtn?.set_style(
            `background-color: ${hexToRgbaCss(pal.fg, pal.light ? 0.08 : 0.08)}; color: ${pal.muted};`
        );
        this._indicator?.setColor(hexToRgbaCss(pal.accent, pal.light ? 0.28 : 0.24));
        this._syncDockItemStyles(false);
    }

    highlight(index) {
        if (index < 0 || index >= this._items.length)
            return;
        const animate = this._hasHighlightedOnce && animationsEnabled();
        this._hasHighlightedOnce = true;
        this._selectedIndex = index;

        const entry = this._items[index];
        this._indicator?.select(entry.btn, animate);
        this._scrollToButton(entry.btn);
        this._syncDockItemStyles(animate);
        this._updatePreview(entry.win);
    }

    _scrollToButton(btn) {
        const hadj = this._dockScroll?.hadjustment;
        if (!hadj || !btn)
            return;
        const box = btn.get_allocation_box();
        if (!(box.get_width() > 0))
            return;
        const pad = 12;
        if (box.x1 - pad < hadj.value)
            hadj.value = Math.max(0, box.x1 - pad);
        else if (box.x2 + pad > hadj.value + hadj.page_size)
            hadj.value = Math.min(hadj.upper - hadj.page_size, box.x2 + pad - hadj.page_size);
    }

    _syncDockItemStyles(animate) {
        const pal = this._palette;
        const accent = pal?.accent || '#88bbe4';
        const idleDot = hexToRgbaCss(pal?.fg || '#eef3f8', 0.34);

        this._items.forEach((entry, i) => {
            const active = i === this._selectedIndex;
            const targetScale = active ? 1.12 : 0.96;
            const targetOpacity = active ? 255 : 204;

            if (animate) {
                entry.iconWrap.ease({
                    scale_x: targetScale,
                    scale_y: targetScale,
                    opacity: targetOpacity,
                    duration: 170,
                    mode: Clutter.AnimationMode.EASE_OUT_BACK,
                });
            } else {
                entry.iconWrap.remove_all_transitions();
                entry.iconWrap.set_scale(targetScale, targetScale);
                entry.iconWrap.opacity = targetOpacity;
            }

            entry.dots.forEach((dot, dIdx) => {
                const pill = active && dIdx === 0;
                dot.set_style(
                    `background-color: ${active ? accent : idleDot}; ` +
                    `width: ${pill ? 12 : 4}px; height: 4px;`
                );
            });
        });
    }

    _clearPreviewClone() {
        if (this._previewClone) {
            this._previewClone.set_source(null);
            this._previewClone.destroy();
            this._previewClone = null;
        }
        this._previewFrame.set_child(null);
    }

    _updatePreview(win) {
        this._clearPreviewClone();
        if (!win)
            return;

        const app = appForWindow(win);
        const appName = app?.get_name() || win.get_wm_class() || 'Janela';
        const title = (win.get_title() || appName).trim();

        this._appLabel.text = appName;
        this._titleLabel.text = title !== appName ? title : (win.minimized ? 'Janela minimizada' : appName);
        this._wsBadge.text = workspaceBadgeText(win);

        const smallIcon = app
            ? app.create_icon_texture(24)
            : new St.Icon({icon_name: 'application-x-executable', icon_size: 24});
        this._metaIconBin.set_child(smallIcon);

        const comp = win.get_compositor_private();
        const cw = comp?.width ?? 0;
        const ch = comp?.height ?? 0;

        if (comp && cw > 0 && ch > 0 && !win.minimized) {
            const scale = Math.min(PREVIEW_W / cw, PREVIEW_H / ch);
            const w = Math.max(1, Math.round(cw * scale));
            const h = Math.max(1, Math.round(ch * scale));
            this._previewClone = new Clutter.Clone({
                source: comp,
                width: w,
                height: h,
                reactive: false,
            });
            this._previewFrame.set_child(this._previewClone);
        } else {
            const fallback = new St.BoxLayout({
                orientation: Clutter.Orientation.VERTICAL,
                style_class: 'bs-preview-fallback',
                x_align: Clutter.ActorAlign.CENTER,
                y_align: Clutter.ActorAlign.CENTER,
            });
            fallback.add_child(app
                ? app.create_icon_texture(56)
                : new St.Icon({icon_name: 'application-x-executable', icon_size: 56}));
            const lbl = new St.Label({
                text: win.minimized ? 'Minimizada' : appName,
                style_class: 'bs-fallback-label',
                x_align: Clutter.ActorAlign.CENTER,
            });
            lbl.set_style(`color: ${this._palette?.muted || '#aeb8c6'};`);
            fallback.add_child(lbl);
            this._previewFrame.set_child(fallback);
        }
    }

    _cleanup() {
        this._clearPreviewClone();
        for (const entry of this._items) {
            if (entry.unmanagedId) {
                entry.win.disconnect(entry.unmanagedId);
                entry.unmanagedId = 0;
            }
        }
        this._items = [];
        this._windows = [];
        this._indicator?.destroy();
        this._indicator = null;
        this._previewGlass?.destroy();
        this._previewGlass = null;
        this._dockGlass?.destroy();
        this._dockGlass = null;
    }
});

export const BocchiSwitcherPopup = GObject.registerClass(
class BocchiSwitcherPopup extends SwitcherPopup.SwitcherPopup {
    _init(mode = 'windows') {
        super._init();
        this._mode = mode;
        this._winSettings = new Gio.Settings({schema_id: 'org.gnome.shell.window-switcher'});
        this._paletteWatcher = new PaletteWatcher(
            pal => this._switcherList?._applyPalette(pal),
            'Bocchi Switcher'
        );

        const windows = this._collectWindows();
        this._switcherList = new GlassBentoList(windows, this._paletteWatcher.palette);
        this._items = this._switcherList.windows;
    }

    _collectWindows() {
        const activeWs = global.workspace_manager.get_active_workspace();
        const curWsOnly = this._winSettings.get_boolean('current-workspace-only');
        const workspace = (this._mode === 'windows' && curWsOnly) ? activeWs : null;

        let windows = getWindows(workspace);
        if (this._mode === 'group') {
            const focused = global.display.focus_window;
            if (focused) {
                const key = appKeyForWindow(focused);
                const same = windows.filter(w => appKeyForWindow(w) === key);
                if (same.length > 0)
                    windows = same;
            }
        }
        return windows;
    }

    vfunc_allocate(box) {
        this.set_allocation(box);
        if (!this._switcherList)
            return;

        const monitor = Main.layoutManager.currentMonitor ?? Main.layoutManager.primaryMonitor;
        const pad = 24;
        const maxW = monitor.width - pad * 2;
        const maxH = monitor.height - pad * 2;
        const [, rawW] = this._switcherList.get_preferred_width(-1);
        const natW = Math.min(maxW, Math.max(PREVIEW_CARD_W, Math.ceil(rawW)));
        const [, rawH] = this._switcherList.get_preferred_height(natW);
        const natH = Math.min(maxH, Math.ceil(rawH));

        const childBox = new Clutter.ActorBox();
        childBox.x1 = monitor.x + Math.floor((monitor.width - natW) / 2);
        childBox.x2 = childBox.x1 + natW;
        childBox.y1 = monitor.y + Math.floor((monitor.height - natH) / 2);
        childBox.y2 = childBox.y1 + natH;
        this._switcherList.allocate(childBox);
    }

    _showImmediately() {
        if (this._initialDelayTimeoutId === 0)
            return;

        GLib.source_remove(this._initialDelayTimeoutId);
        this._initialDelayTimeoutId = 0;

        Main.osdWindowManager.hideAll();
        this.opacity = 255;
        this._switcherList.setGlassActive(true);

        if (animationsEnabled()) {
            this._switcherList.opacity = 0;
            this._switcherList.translation_y = 6;
            this._switcherList.ease({
                opacity: 255,
                translation_y: 0,
                duration: POP_IN_MS,
                mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
                onComplete: () => this._switcherList?.setGlassActive(true),
            });
        }
    }

    _keyPressHandler(keysym, action) {
        const rtl = Clutter.get_default_text_direction() === Clutter.TextDirection.RTL;
        if (action === Meta.KeyBindingAction.SWITCH_APPLICATIONS ||
            action === Meta.KeyBindingAction.SWITCH_WINDOWS ||
            action === Meta.KeyBindingAction.SWITCH_GROUP) {
            this._select(this._next());
            return Clutter.EVENT_STOP;
        }
        if (action === Meta.KeyBindingAction.SWITCH_APPLICATIONS_BACKWARD ||
            action === Meta.KeyBindingAction.SWITCH_WINDOWS_BACKWARD ||
            action === Meta.KeyBindingAction.SWITCH_GROUP_BACKWARD ||
            keysym === Clutter.KEY_ISO_Left_Tab) {
            this._select(this._previous());
            return Clutter.EVENT_STOP;
        }
        if (keysym === Clutter.KEY_Left || keysym === Clutter.KEY_Up) {
            this._select(rtl ? this._next() : this._previous());
            return Clutter.EVENT_STOP;
        }
        if (keysym === Clutter.KEY_Right || keysym === Clutter.KEY_Down) {
            this._select(rtl ? this._previous() : this._next());
            return Clutter.EVENT_STOP;
        }
        if (keysym >= Clutter.KEY_1 && keysym <= Clutter.KEY_9) {
            const target = keysym - Clutter.KEY_1;
            if (target < this._items.length) {
                this._select(target);
                return Clutter.EVENT_STOP;
            }
        }
        if (keysym === Clutter.KEY_w || keysym === Clutter.KEY_W || keysym === Clutter.KEY_F4) {
            const win = this._items[this._selectedIndex];
            if (win)
                win.delete(global.get_current_time());
            return Clutter.EVENT_STOP;
        }
        if (keysym === Clutter.KEY_m || keysym === Clutter.KEY_M) {
            const win = this._items[this._selectedIndex];
            if (win) {
                if (win.minimized)
                    win.unminimize();
                else
                    win.minimize();
                this._switcherList.highlight(this._selectedIndex);
            }
            return Clutter.EVENT_STOP;
        }
        return Clutter.EVENT_PROPAGATE;
    }

    _finish(timestamp) {
        const win = this._items[this._selectedIndex];
        if (win)
            Main.activateWindow(win, timestamp);
        super._finish(timestamp);
    }

    _onDestroy() {
        this._switcherList?.setGlassActive(false);
        this._paletteWatcher?.destroy();
        this._paletteWatcher = null;
        this._winSettings = null;
        super._onDestroy();
    }
});
