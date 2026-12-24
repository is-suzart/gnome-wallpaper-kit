import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Pango from 'gi://Pango';
import St from 'gi://St';

import * as Layout from 'resource:///org/gnome/shell/ui/layout.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Volume from 'resource:///org/gnome/shell/ui/status/volume.js';

import {GlassSurface} from '../../bento/glassSurface.js';
import {hexToRgbaCss, PaletteWatcher} from '../../palette.js';

const HIDE_TIMEOUT_MS = 1550;
const FADE_IN_MS = 150;
const FADE_OUT_MS = 180;
const LEVEL_ANIM_MS = 110;
const BAR_WIDTH = 196;
const BAR_HEIGHT = 8;

function animationsEnabled() {
    try {
        return St.Settings.get().enable_animations !== false;
    } catch {
        return true;
    }
}

function iconNameFromGIcon(icon) {
    if (!icon)
        return '';
    if (typeof icon === 'string')
        return icon;
    if (icon instanceof Gio.ThemedIcon) {
        const names = icon.get_names();
        return names?.[0] || '';
    }
    return '';
}

function activeAudioOutputLabel() {
    try {
        const ctrl = Volume.getMixerControl?.();
        const sink = ctrl?.get_default_sink();
        if (!sink)
            return 'Volume';
        const dev = ctrl.lookup_device_from_stream(sink);
        const desc = (dev?.description || sink.description || '').trim();
        const origin = (dev?.origin || '').trim();
        if (/^(speaker|alto-falante|built-in audio)/i.test(desc))
            return 'Alto-falante';
        if (origin && !/(high definition audio|pci|built-in|internal|hda|alc\d+)/i.test(origin))
            return origin;
        if (desc && !/(high definition audio|pci|built-in)/i.test(desc))
            return desc;
    } catch {
        // Fall through to generic label.
    }
    return 'Volume';
}

function inferTitle(icon, explicitLabel, level) {
    if (explicitLabel && String(explicitLabel).trim().length > 0)
        return String(explicitLabel).trim();

    const name = iconNameFromGIcon(icon).toLowerCase();
    if (name.includes('audio-volume') || name.includes('headphones') || name.includes('headset'))
        return activeAudioOutputLabel();
    if (name.includes('microphone') || name.includes('audio-input'))
        return 'Microfone';
    if (name.includes('keyboard-brightness'))
        return 'Brilho do teclado';
    if (name.includes('display-brightness'))
        return 'Brilho';
    if (name.includes('touchpad'))
        return 'Touchpad';
    if (name.includes('airplane'))
        return 'Modo avião';
    return level != null ? 'Nível' : '';
}

const BocchiOsdWindow = GObject.registerClass(
class BocchiOsdWindow extends Clutter.Actor {
    _init(monitorIndex, palette) {
        super._init({
            x_expand: true,
            y_expand: true,
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.END,
            reactive: false,
            visible: false,
        });

        this._palette = palette;
        this._hideTimeoutId = 0;
        this._unredirectDisabled = false;
        this._isMuted = false;

        this.add_constraint(new Layout.MonitorConstraint({index: monitorIndex}));

        this._host = new St.Widget({
            layout_manager: new Clutter.BinLayout(),
            style_class: 'bo-osd-host',
            reactive: false,
        });
        this.add_child(this._host);

        this._surface = new St.BoxLayout({
            style_class: 'bo-osd-pill',
            y_align: Clutter.ActorAlign.CENTER,
            reactive: false,
        });

        // Left circular icon badge
        this._icon = new St.Icon({
            icon_size: 20,
            style_class: 'bo-osd-icon',
        });
        this._iconBadge = new St.Bin({
            style_class: 'bo-osd-icon-badge',
            width: 40,
            height: 40,
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
            child: this._icon,
        });
        this._surface.add_child(this._iconBadge);

        // Right column: [title + %] + [animated Bento bar]
        this._body = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            style_class: 'bo-osd-body',
            y_align: Clutter.ActorAlign.CENTER,
        });

        const topRow = new St.BoxLayout({
            style_class: 'bo-osd-top-row',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._titleLabel = new St.Label({
            text: '',
            style_class: 'bo-osd-title',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._titleLabel.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        this._pctLabel = new St.Label({
            text: '',
            style_class: 'bo-osd-pct',
            y_align: Clutter.ActorAlign.CENTER,
        });
        topRow.add_child(this._titleLabel);
        topRow.add_child(this._pctLabel);
        this._body.add_child(topRow);

        this._barTrack = new St.Widget({
            style_class: 'bo-osd-track',
            layout_manager: new Clutter.FixedLayout(),
            width: BAR_WIDTH,
            height: BAR_HEIGHT,
            clip_to_allocation: true,
        });
        this._barFill = new St.Widget({
            style_class: 'bo-osd-fill',
            width: 0,
            height: BAR_HEIGHT,
        });
        this._barNotch = new St.Widget({
            style_class: 'bo-osd-notch',
            width: 2,
            height: BAR_HEIGHT,
            visible: false,
        });
        this._barTrack.add_child(this._barFill);
        this._barTrack.add_child(this._barNotch);
        this._body.add_child(this._barTrack);

        this._surface.add_child(this._body);
        this._host.add_child(this._surface);

        this._glass = new GlassSurface({
            surface: this._surface,
            host: this._host,
            radius: 22,
            blurRadius: 34,
            alphaDark: 0.66,
            alphaOled: 0.78,
            alphaLight: 0.86,
        });

        Main.uiGroup.add_child(this);
        this.applyPalette(palette);

        this.connect('destroy', () => this._cleanup());
    }

    applyPalette(pal) {
        this._palette = pal;
        if (!pal)
            return;
        this._glass?.applyPalette(pal);
        this._syncColors();
    }

    _syncColors() {
        const pal = this._palette;
        if (!pal)
            return;
        const muted = this._isMuted;
        const accent = pal.accent || '#88bbe4';
        const badgeBg = muted
            ? hexToRgbaCss(pal.fg, pal.light ? 0.08 : 0.09)
            : hexToRgbaCss(accent, pal.light ? 0.22 : 0.20);
        const iconColor = muted ? pal.muted : accent;

        this._iconBadge.set_style(`background-color: ${badgeBg};`);
        this._icon.set_style(`color: ${iconColor};`);
        this._titleLabel.set_style(`color: ${pal.fg};`);
        this._pctLabel.set_style(`color: ${muted ? pal.muted : accent};`);
        this._barTrack.set_style(`background-color: ${hexToRgbaCss(pal.fg, pal.light ? 0.14 : 0.14)};`);
        this._barFill.set_style(`background-color: ${muted ? pal.muted : accent};`);
        this._barNotch.set_style(`background-color: ${hexToRgbaCss(pal.fg, 0.45)};`);
    }

    showOsd(icon, label, level, maxLevel, statusBadge = null, dimmed = false) {
        if (!icon)
            return;

        this._icon.gicon = icon;
        const iconName = iconNameFromGIcon(icon).toLowerCase();
        const hasLevel = typeof level === 'number' && Number.isFinite(level);
        const safeMax = (typeof maxLevel === 'number' && maxLevel > 0) ? maxLevel : 1;

        this._isMuted = dimmed || iconName.includes('muted') || (hasLevel && level <= 0.001);
        const title = inferTitle(icon, label, hasLevel ? level : null);

        this._titleLabel.text = title;
        this._titleLabel.visible = Boolean(title);

        if (hasLevel) {
            const pct = Math.round(Math.max(0, level) * 100);
            this._pctLabel.text = this._isMuted && iconName.includes('audio') ? 'Mudo' : `${pct}%`;
            this._pctLabel.visible = true;
            this._barTrack.visible = true;

            const ratio = Math.min(1, Math.max(0, level / safeMax));
            const targetW = Math.round(ratio * BAR_WIDTH);

            if (safeMax > 1.05) {
                this._barNotch.visible = true;
                this._barNotch.set_position(Math.round((1 / safeMax) * BAR_WIDTH), 0);
            } else {
                this._barNotch.visible = false;
            }

            if (this.visible && animationsEnabled()) {
                this._barFill.ease({
                    width: targetW,
                    duration: LEVEL_ANIM_MS,
                    mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
                });
            } else {
                this._barFill.remove_all_transitions();
                this._barFill.width = targetW;
            }
        } else {
            this._pctLabel.text = statusBadge || '';
            this._pctLabel.visible = Boolean(statusBadge);
            this._barTrack.visible = false;
        }

        this._body.visible = this._titleLabel.visible || this._barTrack.visible;
        this._syncColors();

        if (!this.visible) {
            if (!this._unredirectDisabled) {
                global.compositor.disable_unredirect();
                this._unredirectDisabled = true;
            }
            super.show();
            this.get_parent()?.set_child_above_sibling(this, null);
            this._glass?.setActive(true);

            this.remove_all_transitions();
            if (animationsEnabled()) {
                this.opacity = 0;
                this.translation_y = 12;
                this.ease({
                    opacity: 255,
                    translation_y: 0,
                    duration: FADE_IN_MS,
                    mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
                    onComplete: () => this._glass?.syncGeometry(),
                });
            } else {
                this.opacity = 255;
                this.translation_y = 0;
                this._glass?.syncGeometry();
            }
        } else {
            this.remove_all_transitions();
            this.opacity = 255;
            this.translation_y = 0;
            this._glass?.syncGeometry();
        }

        if (this._hideTimeoutId)
            GLib.source_remove(this._hideTimeoutId);
        this._hideTimeoutId = GLib.timeout_add_once(
            GLib.PRIORITY_DEFAULT,
            HIDE_TIMEOUT_MS,
            () => this._hide()
        );
    }

    cancel() {
        if (this._hideTimeoutId) {
            GLib.source_remove(this._hideTimeoutId);
            this._hideTimeoutId = 0;
        }
        if (this.visible)
            this._hide();
    }

    _hide() {
        this._hideTimeoutId = 0;
        this.remove_all_transitions();
        if (animationsEnabled()) {
            this.ease({
                opacity: 0,
                translation_y: 8,
                duration: FADE_OUT_MS,
                mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                onComplete: () => this._finishHide(),
            });
        } else {
            this._finishHide();
        }
    }

    _finishHide() {
        this._glass?.setActive(false);
        super.hide();
        this.translation_y = 0;
        if (this._unredirectDisabled) {
            global.compositor.enable_unredirect();
            this._unredirectDisabled = false;
        }
    }

    _cleanup() {
        if (this._hideTimeoutId) {
            GLib.source_remove(this._hideTimeoutId);
            this._hideTimeoutId = 0;
        }
        if (this._unredirectDisabled) {
            global.compositor.enable_unredirect();
            this._unredirectDisabled = false;
        }
        this._glass?.destroy();
        this._glass = null;
    }
});

export class BocchiOsdManager {
    constructor() {
        this._windows = [];
        this._paletteWatcher = new PaletteWatcher(
            pal => this._applyPalette(pal),
            'Bocchi OSD'
        );
        this._palette = this._paletteWatcher.palette;

        this._monitorsId = Main.layoutManager.connect('monitors-changed',
            () => this._syncMonitors());
        this._syncMonitors();

        const mgr = Main.osdWindowManager;
        this._origShowOsd = mgr._showOsdWindow;
        this._origHideAll = mgr.hideAll;

        mgr._showOsdWindow = (monitorIndex, icon, label, level, maxLevel) => {
            const win = this._windows[monitorIndex];
            if (win)
                win.showOsd(icon, label, level, maxLevel);
        };
        mgr.hideAll = () => {
            for (const win of this._windows)
                win?.cancel();
            this._origHideAll?.call(mgr);
        };

        this._setupLockKeys();
    }

    _setupLockKeys() {
        this._keymap = null;
        this._keymapId = 0;
        try {
            const backend = global.stage.get_context?.()?.get_backend?.() ??
                Clutter.get_default_backend?.();
            const seat = backend?.get_default_seat?.();
            this._keymap = seat?.get_keymap() ?? null;
            if (!this._keymap)
                return;
            this._capsState = this._keymap.get_caps_lock_state();
            this._numState = this._keymap.get_num_lock_state();
            this._keymapId = this._keymap.connect('state-changed', () => this._onKeymapChanged());
        } catch (error) {
            console.warn(`Bocchi OSD (keymap): ${error.message}`);
        }
    }

    _onKeymapChanged() {
        if (!this._keymap)
            return;
        const caps = this._keymap.get_caps_lock_state();
        const num = this._keymap.get_num_lock_state();

        if (caps !== this._capsState) {
            this._capsState = caps;
            this._showLockOsd('keyboard-caps-lock-filled-symbolic', 'Caps Lock', caps);
        } else if (num !== this._numState) {
            this._numState = num;
            this._showLockOsd('input-keyboard-symbolic', 'Num Lock', num);
        }
    }

    _showLockOsd(iconName, title, active) {
        const monIdx = global.display.get_current_monitor();
        const win = this._windows[monIdx] ?? this._windows[0];
        if (!win)
            return;
        const gicon = new Gio.ThemedIcon({name: iconName});
        win.showOsd(gicon, title, null, null, active ? 'Ativado' : 'Desativado', !active);
    }

    _syncMonitors() {
        const count = Main.layoutManager.monitors.length;
        for (let i = 0; i < count; i++) {
            if (!this._windows[i])
                this._windows[i] = new BocchiOsdWindow(i, this._palette);
        }
        for (let i = count; i < this._windows.length; i++) {
            this._windows[i]?.destroy();
            this._windows[i] = null;
        }
        this._windows.length = count;
    }

    _applyPalette(pal) {
        this._palette = pal;
        for (const win of this._windows)
            win?.applyPalette(pal);
    }

    destroy() {
        const mgr = Main.osdWindowManager;
        if (mgr && this._origShowOsd)
            mgr._showOsdWindow = this._origShowOsd;
        if (mgr && this._origHideAll)
            mgr.hideAll = this._origHideAll;
        this._origShowOsd = null;
        this._origHideAll = null;

        if (this._keymap && this._keymapId) {
            this._keymap.disconnect(this._keymapId);
            this._keymapId = 0;
        }
        this._keymap = null;

        if (this._monitorsId) {
            Main.layoutManager.disconnect(this._monitorsId);
            this._monitorsId = 0;
        }
        for (const win of this._windows)
            win?.destroy();
        this._windows = [];

        this._paletteWatcher?.destroy();
        this._paletteWatcher = null;
    }
}
