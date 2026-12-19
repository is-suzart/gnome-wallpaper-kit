import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Pango from 'gi://Pango';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

import {GlassSurface} from '../../bento/glassSurface.js';
import {BluetoothBatteryBackend, summaryPercent} from './btBackend.js';
import {hexToRgbaCss, PaletteWatcher} from '../../palette.js';

const HOVER_OPEN_MS = 130;
const HOVER_CLOSE_MS = 190;

function animationsEnabled() {
    try {
        return St.Settings.get().enable_animations !== false;
    } catch {
        return true;
    }
}

function barColorForPct(pct, theme) {
    if (pct <= 15)
        return theme.danger;
    if (pct <= 25)
        return theme.warn;
    return theme.barFill;
}

class HoverDetailCard {
    constructor(palette, onHoverChanged) {
        this._palette = palette;
        this._onHoverChanged = onHoverChanged;
        this._open = false;

        this.actor = new St.Widget({
            layout_manager: new Clutter.BinLayout(),
            style_class: 'bb-hover-host',
            reactive: true,
            visible: false,
        });

        this._surface = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            style_class: 'bb-hover-card',
            width: 276,
            reactive: true,
        });

        this._content = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            style_class: 'bb-hover-content',
            x_expand: true,
        });
        this._surface.add_child(this._content);

        this._hintLabel = new St.Label({
            text: 'Clique: Bluetooth · Botão direito: opções',
            style_class: 'bb-hover-hint',
            x_align: Clutter.ActorAlign.CENTER,
        });
        this._surface.add_child(this._hintLabel);

        this.actor.add_child(this._surface);

        this._glass = new GlassSurface({
            surface: this._surface,
            host: this.actor,
            radius: 18,
            blurRadius: 34,
            alphaDark: 0.68,
            alphaOled: 0.80,
            alphaLight: 0.88,
        });

        this.actor.connect('enter-event', () => {
            this._onHoverChanged?.(true);
            return Clutter.EVENT_PROPAGATE;
        });
        this.actor.connect('leave-event', () => {
            this._onHoverChanged?.(false);
            return Clutter.EVENT_PROPAGATE;
        });

        Main.uiGroup.add_child(this.actor);
        this.applyPalette(palette);
    }

    get isOpen() {
        return this._open;
    }

    _darkGlassTheme() {
        const pal = this._palette;
        const accent = pal?.accent || '#88bbe4';
        const fg = pal?.fg || '#eef3f8';
        const muted = pal?.muted || '#9eb0c4';
        const deep = pal?.deep || '#171c24';
        const isLight = Boolean(pal?.light);
        return {
            ink: fg,
            inkMuted: muted,
            cardBg: isLight ? hexToRgbaCss(deep, 0.32) : hexToRgbaCss(deep, 0.56),
            cardBorder: hexToRgbaCss(fg, isLight ? 0.12 : 0.10),
            subCardBg: hexToRgbaCss(fg, isLight ? 0.07 : 0.06),
            trackBg: hexToRgbaCss(fg, isLight ? 0.16 : 0.16),
            barFill: accent,
            warn: isLight ? '#9a5b00' : '#f5b963',
            danger: isLight ? '#b91c1c' : '#f87171',
        };
    }

    applyPalette(pal) {
        this._palette = pal;
        if (!pal)
            return;
        this._glass?.applyPalette(pal);
        this._hintLabel?.set_style(`color: ${pal.muted};`);
    }

    update(devices, showCase, buildCardsFn) {
        this._content.destroy_all_children();
        if (!devices.length) {
            this.hide(true);
            return;
        }
        const theme = this._darkGlassTheme();
        buildCardsFn(this._content, devices, theme, showCase, true);
        if (this._open)
            this._glass?.syncGeometry();
    }

    showFor(anchor) {
        if (!anchor || !anchor.mapped)
            return;

        this.actor.get_parent()?.set_child_above_sibling(this.actor, null);
        this.actor.visible = true;
        this._positionBelow(anchor);
        this._glass?.setActive(true);

        if (this._open) {
            this._glass?.syncGeometry();
            return;
        }
        this._open = true;
        this.actor.remove_all_transitions();
        if (animationsEnabled()) {
            this.actor.opacity = 0;
            this.actor.translation_y = -6;
            this.actor.ease({
                opacity: 255,
                translation_y: 0,
                duration: 140,
                mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
                onComplete: () => this._glass?.syncGeometry(),
            });
        } else {
            this.actor.opacity = 255;
            this.actor.translation_y = 0;
            this._glass?.syncGeometry();
        }
    }

    _positionBelow(anchor) {
        const [ax, ay] = anchor.get_transformed_position();
        const [aw, ah] = anchor.get_transformed_size();
        const monitor = Main.layoutManager.findMonitorForActor(anchor) ?? Main.layoutManager.primaryMonitor;
        const cardW = 276;
        const margin = 10;
        let x = Math.round(ax + aw / 2 - cardW / 2);
        if (monitor)
            x = Math.max(monitor.x + margin, Math.min(monitor.x + monitor.width - cardW - margin, x));
        const y = Math.round(ay + ah + 8);
        this.actor.set_position(x, y);
    }

    hide(immediate = false) {
        if (!this._open && !this.actor.visible)
            return;
        this._open = false;
        this.actor.remove_all_transitions();
        if (immediate || !animationsEnabled()) {
            this._glass?.setActive(false);
            this.actor.visible = false;
            this.actor.translation_y = 0;
            return;
        }
        this.actor.ease({
            opacity: 0,
            translation_y: -4,
            duration: 130,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            onComplete: () => {
                if (!this._open) {
                    this._glass?.setActive(false);
                    this.actor.visible = false;
                    this.actor.translation_y = 0;
                }
            },
        });
    }

    destroy() {
        this._glass?.destroy();
        this._glass = null;
        this.actor.destroy();
    }
}

export class BluetoothBatteryController {
    constructor(uuid, settings, openPreferences) {
        this._uuid = uuid;
        this._settings = settings;
        this._openPreferences = openPreferences;
        this._destroyed = false;
        this._attached = false;
        this._retryId = 0;
        this._themeSignalId = 0;
        this._subtitleSignalId = 0;
        this._settingsIds = [];
        this._updatingSubtitle = false;
        this._origSubtitle = '';
        this._hoverOpenId = 0;
        this._hoverCloseId = 0;
        this._pointerOnIndicator = false;
        this._pointerOnCard = false;

        this._paletteWatcher = new PaletteWatcher(pal => {
            this._palette = pal;
            this._hoverCard?.applyPalette(pal);
            this._applyTheme();
        }, 'Bocchi BT Battery');
        this._palette = this._paletteWatcher.palette;

        this._hoverCard = new HoverDetailCard(this._palette, inside => {
            this._pointerOnCard = inside;
            if (inside)
                this._cancelHoverClose();
            else
                this._scheduleHoverClose();
        });

        for (const key of ['panel-mode', 'hover-details', 'show-case']) {
            this._settingsIds.push(
                this._settings.connect(`changed::${key}`, () => {
                    if (!this._settings.get_boolean('hover-details'))
                        this._hoverCard?.hide(true);
                    this._refresh();
                })
            );
        }

        this._backend = new BluetoothBatteryBackend(() => this._refresh());
        this._buildIndicator();
        this._tryAttachQuickSettings();
    }

    _buildIndicator() {
        this._indicator = new PanelMenu.Button(0.5, 'Bateria Bluetooth', true);
        this._indicator.visible = false;

        const box = new St.BoxLayout({
            style_class: 'bb-panel-box',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._panelIcon = new St.Icon({
            icon_name: 'audio-headphones-symbolic',
            icon_size: 14,
            style_class: 'system-status-icon bb-panel-icon',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._panelLabel = new St.Label({
            text: '',
            style_class: 'bb-panel-label',
            y_align: Clutter.ActorAlign.CENTER,
        });
        box.add_child(this._panelIcon);
        box.add_child(this._panelLabel);
        this._indicator.add_child(box);

        this._indicator.connect('enter-event', () => {
            this._pointerOnIndicator = true;
            this._cancelHoverClose();
            this._scheduleHoverOpen();
            return Clutter.EVENT_PROPAGATE;
        });
        this._indicator.connect('leave-event', () => {
            this._pointerOnIndicator = false;
            this._cancelHoverOpen();
            this._scheduleHoverClose();
            return Clutter.EVENT_PROPAGATE;
        });

        const leftClick = new Clutter.ClickGesture();
        leftClick.set_required_button(Clutter.BUTTON_PRIMARY);
        leftClick.connect('recognize', () => {
            this._hoverCard?.hide(true);
            this._openBluetoothMenu();
        });
        this._indicator.add_action(leftClick);

        const rightClick = new Clutter.ClickGesture();
        rightClick.set_required_button(Clutter.BUTTON_SECONDARY);
        rightClick.connect('recognize', () => {
            this._hoverCard?.hide(true);
            this._openPreferences?.();
        });
        this._indicator.add_action(rightClick);

        Main.panel.addToStatusArea(this._uuid, this._indicator);
    }

    _scheduleHoverOpen() {
        if (this._destroyed || !this._settings.get_boolean('hover-details'))
            return;
        if (Main.panel.statusArea.quickSettings?.menu?.isOpen)
            return;
        this._cancelHoverOpen();
        this._hoverOpenId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, HOVER_OPEN_MS, () => {
            this._hoverOpenId = 0;
            if (!this._destroyed && this._pointerOnIndicator) {
                const devices = this._backend.getConnectedWithBattery();
                if (devices.length > 0) {
                    this._hoverCard.update(
                        devices,
                        this._settings.get_boolean('show-case'),
                        (box, devs, theme, showCase, compact) =>
                            this._populateCards(box, devs, theme, showCase, compact)
                    );
                    this._hoverCard.showFor(this._indicator);
                }
            }
            return GLib.SOURCE_REMOVE;
        });
    }

    _cancelHoverOpen() {
        if (this._hoverOpenId) {
            GLib.Source.remove(this._hoverOpenId);
            this._hoverOpenId = 0;
        }
    }

    _scheduleHoverClose() {
        this._cancelHoverClose();
        this._hoverCloseId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, HOVER_CLOSE_MS, () => {
            this._hoverCloseId = 0;
            if (!this._pointerOnIndicator && !this._pointerOnCard)
                this._hoverCard?.hide(false);
            return GLib.SOURCE_REMOVE;
        });
    }

    _cancelHoverClose() {
        if (this._hoverCloseId) {
            GLib.Source.remove(this._hoverCloseId);
            this._hoverCloseId = 0;
        }
    }

    _openBluetoothMenu() {
        const qs = Main.panel.statusArea.quickSettings;
        if (!qs?.menu)
            return;
        if (!qs.menu.isOpen)
            qs.menu.open(true);
        if (this._btToggle?.menu && !this._btToggle.menu.isOpen)
            this._btToggle.menu.open(true);
    }

    _tryAttachQuickSettings() {
        if (this._destroyed || this._attached)
            return;

        const qs = Main.panel.statusArea.quickSettings;
        const btIndicator = qs?._bluetooth;
        const btToggle = btIndicator?.quickSettingsItems?.[0];

        if (!btToggle || !btToggle.menu) {
            if (!this._retryId) {
                this._retryId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 450, () => {
                    this._retryId = 0;
                    this._tryAttachQuickSettings();
                    return GLib.SOURCE_REMOVE;
                });
            }
            return;
        }

        this._attached = true;
        this._btToggle = btToggle;
        this._btMenu = btToggle.menu;
        this._origSubtitle = btToggle.subtitle || '';

        this._batterySection = new PopupMenu.PopupMenuSection();
        this._cardsBox = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            style_class: 'bb-cards-box',
            x_expand: true,
        });
        this._batterySection.box.add_child(this._cardsBox);
        this._btMenu.addMenuItem(this._batterySection, 0);

        this._themeSignalId = this._btMenu.box.connect('style-changed',
            () => this._applyTheme());
        this._subtitleSignalId = this._btToggle.connect('notify::subtitle', () => {
            if (!this._updatingSubtitle) {
                this._origSubtitle = this._btToggle.subtitle || '';
                this._syncToggleSubtitle();
            }
        });

        this._applyTheme();
        this._refresh();
    }

    _computeTheme() {
        const pal = this._palette;
        let isLightBg = false;
        try {
            if (this._btMenu?.box) {
                const bg = this._btMenu.box.get_theme_node().get_background_color();
                if (bg && bg.alpha > 20) {
                    const lum = (0.2126 * bg.red + 0.7152 * bg.green + 0.0722 * bg.blue) / 255;
                    isLightBg = lum > 0.46;
                } else {
                    isLightBg = Boolean(pal?.light);
                }
            }
        } catch {
            isLightBg = Boolean(pal?.light);
        }

        if (isLightBg) {
            return {
                ink: '#101822',
                inkMuted: 'rgba(16, 24, 34, 0.68)',
                cardBg: 'rgba(16, 24, 34, 0.10)',
                cardBorder: 'rgba(16, 24, 34, 0.14)',
                subCardBg: 'rgba(16, 24, 34, 0.09)',
                trackBg: 'rgba(16, 24, 34, 0.20)',
                barFill: '#101822',
                warn: '#9a5b00',
                danger: '#b91c1c',
            };
        }

        const accent = pal?.accent || '#88bbe4';
        const fg = pal?.fg || '#eef3f8';
        const muted = pal?.muted || '#9eb0c4';
        const deep = pal?.deep || '#171c24';
        return {
            ink: fg,
            inkMuted: muted,
            cardBg: hexToRgbaCss(deep, 0.56),
            cardBorder: hexToRgbaCss(fg, 0.10),
            subCardBg: hexToRgbaCss(fg, 0.06),
            trackBg: hexToRgbaCss(fg, 0.16),
            barFill: accent,
            warn: '#f5b963',
            danger: '#f87171',
        };
    }

    _applyTheme() {
        this._theme = this._computeTheme();
        this._refresh();
    }

    _refresh() {
        if (this._destroyed)
            return;

        const devices = this._backend.getConnectedWithBattery();
        const showCase = this._settings.get_boolean('show-case');
        this._syncPanelIndicator(devices);
        this._syncToggleSubtitle(devices);
        this._rebuildCards(devices, showCase);
        if (this._hoverCard?.isOpen) {
            this._hoverCard.update(
                devices,
                showCase,
                (box, devs, theme, sc, compact) => this._populateCards(box, devs, theme, sc, compact)
            );
        }
    }

    _syncPanelIndicator(devices) {
        if (!this._indicator)
            return;
        const mode = this._settings.get_string('panel-mode');
        if (mode === 'hidden' || devices.length === 0) {
            this._indicator.visible = false;
            this._hoverCard?.hide(true);
            return;
        }
        const primary = devices[0];
        this._panelIcon.icon_name = primary.iconName;

        if (mode === 'icon') {
            this._panelLabel.text = '';
            this._panelLabel.visible = false;
            this._indicator.visible = true;
            return;
        }

        if (mode === 'compact') {
            const pct = summaryPercent(primary);
            this._panelLabel.text = pct != null ? `${pct}%` : '';
            this._panelLabel.visible = Boolean(this._panelLabel.text);
            this._indicator.visible = true;
            return;
        }

        // 'split'
        const hasPair = typeof primary.left === 'number' && typeof primary.right === 'number';
        if (hasPair) {
            const lChg = primary.leftChg ? '⚡' : '';
            const rChg = primary.rightChg ? '⚡' : '';
            this._panelLabel.text = primary.left === primary.right && !lChg && !rChg
                ? `${primary.left}%`
                : `E ${primary.left}%${lChg} · D ${primary.right}%${rChg}`;
        } else {
            const pct = summaryPercent(primary);
            this._panelLabel.text = pct != null ? `${pct}%` : '';
        }
        this._panelLabel.visible = Boolean(this._panelLabel.text);
        this._indicator.visible = true;
    }

    _syncToggleSubtitle(devices = this._backend.getConnectedWithBattery()) {
        if (!this._btToggle || devices.length === 0)
            return;

        const primary = devices[0];
        let label = '';
        if (typeof primary.left === 'number' && typeof primary.right === 'number') {
            label = `E ${primary.left}% · D ${primary.right}%`;
        } else {
            const pct = summaryPercent(primary);
            if (pct != null)
                label = `${primary.name} · ${pct}%`;
        }
        if (!label || this._btToggle.subtitle === label)
            return;

        this._updatingSubtitle = true;
        this._btToggle.subtitle = label;
        this._updatingSubtitle = false;
    }

    _rebuildCards(devices, showCase) {
        if (!this._cardsBox || !this._batterySection)
            return;

        this._cardsBox.destroy_all_children();
        if (devices.length === 0) {
            this._batterySection.actor.visible = false;
            return;
        }

        const t = this._theme || this._computeTheme();
        this._batterySection.actor.visible = true;
        this._populateCards(this._cardsBox, devices, t, showCase, false);
    }

    _populateCards(container, devices, t, showCase, inHover) {
        for (const dev of devices) {
            const card = new St.BoxLayout({
                orientation: Clutter.Orientation.VERTICAL,
                style_class: inHover ? 'bb-device-card bb-device-card-hover' : 'bb-device-card',
                x_expand: true,
            });
            card.set_style(`background-color: ${t.cardBg}; border: 1px solid ${t.cardBorder};`);

            const hdr = new St.BoxLayout({
                style_class: 'bb-card-header',
                x_expand: true,
                y_align: Clutter.ActorAlign.CENTER,
            });
            const ic = new St.Icon({
                icon_name: dev.iconName,
                icon_size: 15,
                style_class: 'bb-card-icon',
            });
            ic.set_style(`color: ${t.ink};`);
            const nameLbl = new St.Label({
                text: dev.name,
                style_class: 'bb-card-title',
                x_expand: true,
                y_align: Clutter.ActorAlign.CENTER,
            });
            nameLbl.clutter_text.ellipsize = Pango.EllipsizeMode.END;
            nameLbl.set_style(`color: ${t.ink};`);
            hdr.add_child(ic);
            hdr.add_child(nameLbl);

            const hasSplit = typeof dev.left === 'number' || typeof dev.right === 'number';
            if (!hasSplit && typeof dev.singlePct === 'number') {
                const pctLbl = new St.Label({
                    text: `${dev.singlePct}%`,
                    style_class: 'bb-card-pct',
                    y_align: Clutter.ActorAlign.CENTER,
                });
                pctLbl.set_style(`color: ${barColorForPct(dev.singlePct, t)};`);
                hdr.add_child(pctLbl);
            }
            card.add_child(hdr);

            if (hasSplit) {
                const cellsRow = new St.BoxLayout({
                    style_class: 'bb-cells-row',
                    x_expand: true,
                });
                const slots = [];
                if (typeof dev.left === 'number')
                    slots.push({label: 'E', pct: dev.left, chg: dev.leftChg});
                if (typeof dev.right === 'number')
                    slots.push({label: 'D', pct: dev.right, chg: dev.rightChg});
                if (showCase && typeof dev.casePct === 'number')
                    slots.push({label: 'Case', pct: dev.casePct, chg: dev.caseChg});

                for (const slot of slots)
                    cellsRow.add_child(this._makeBatteryCell(slot.label, slot.pct, slot.chg, t));
                card.add_child(cellsRow);
            } else if (typeof dev.singlePct === 'number') {
                card.add_child(this._makeProgressBar(dev.singlePct, t, 220));
            }

            container.add_child(card);
        }
    }

    _makeBatteryCell(label, pct, charging, t) {
        const cell = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            style_class: 'bb-cell',
            x_expand: true,
        });
        cell.set_style(`background-color: ${t.subCardBg}; border: 1px solid ${t.cardBorder};`);

        const top = new St.BoxLayout({
            style_class: 'bb-cell-top',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        const lbl = new St.Label({
            text: label,
            style_class: 'bb-cell-label',
            x_expand: true,
        });
        lbl.set_style(`color: ${t.inkMuted};`);
        const val = new St.Label({
            text: `${pct}%${charging ? ' ⚡' : ''}`,
            style_class: 'bb-cell-val',
        });
        val.set_style(`color: ${barColorForPct(pct, t)};`);
        top.add_child(lbl);
        top.add_child(val);
        cell.add_child(top);

        cell.add_child(this._makeProgressBar(pct, t, 58));
        return cell;
    }

    _makeProgressBar(pct, t, refWidth) {
        const fillColor = barColorForPct(pct, t);
        const clamped = Math.max(0, Math.min(100, pct));
        const track = new St.Widget({
            style_class: 'bb-bar-track',
            layout_manager: new Clutter.FixedLayout(),
            x_expand: true,
            height: 5,
            clip_to_allocation: true,
        });
        track.set_style(`background-color: ${t.trackBg};`);

        const fill = new St.Widget({
            style_class: 'bb-bar-fill',
            width: Math.round((clamped / 100) * refWidth),
            height: 5,
        });
        fill.set_style(`background-color: ${fillColor};`);
        track.add_child(fill);

        track.connect('notify::allocation', () => {
            const w = Math.round(track.get_allocation_box().get_width());
            const targetW = Math.round((clamped / 100) * w);
            if (w > 0 && fill.width !== targetW)
                fill.width = targetW;
        });
        return track;
    }

    destroy() {
        this._destroyed = true;
        this._cancelHoverOpen();
        this._cancelHoverClose();
        if (this._retryId) {
            GLib.Source.remove(this._retryId);
            this._retryId = 0;
        }
        for (const id of this._settingsIds)
            this._settings.disconnect(id);
        this._settingsIds = [];
        if (this._themeSignalId && this._btMenu?.box) {
            this._btMenu.box.disconnect(this._themeSignalId);
            this._themeSignalId = 0;
        }
        if (this._subtitleSignalId && this._btToggle) {
            this._btToggle.disconnect(this._subtitleSignalId);
            this._subtitleSignalId = 0;
        }
        if (this._btToggle && this._origSubtitle !== undefined) {
            this._updatingSubtitle = true;
            this._btToggle.subtitle = this._origSubtitle;
            this._updatingSubtitle = false;
        }
        if (this._hoverCard) {
            this._hoverCard.destroy();
            this._hoverCard = null;
        }
        if (this._batterySection) {
            this._batterySection.destroy();
            this._batterySection = null;
        }
        if (this._indicator) {
            this._indicator.destroy();
            this._indicator = null;
        }
        this._backend?.destroy();
        this._backend = null;
        this._paletteWatcher?.destroy();
        this._paletteWatcher = null;
        this._settings = null;
        this._btToggle = null;
        this._btMenu = null;
    }
}
