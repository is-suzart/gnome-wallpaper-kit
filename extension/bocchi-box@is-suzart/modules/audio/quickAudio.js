import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Pango from 'gi://Pango';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import * as Slider from 'resource:///org/gnome/shell/ui/slider.js';
import * as Volume from 'resource:///org/gnome/shell/ui/status/volume.js';

import {AudioBackend, VuMonitor} from './audioBackend.js';
import {contrastOnHex, hexToRgbaCss, PaletteWatcher} from '../../palette.js';

const ALLOW_AMPLIFIED_KEY = 'allow-volume-above-100-percent';
const VU_WIDTH = 44;

class AppMixerRow {
    constructor(entry, backend, outputs, theme, maxLevel, onRouteChanged) {
        this.entry = entry;
        this.stream = entry.stream;
        this._backend = backend;
        this._outputs = outputs;
        this._theme = theme;
        this._maxLevel = maxLevel;
        this._onRouteChanged = onRouteChanged;
        this._syncing = false;
        this._dragging = false;
        this._signals = [];

        this.actor = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            style_class: 'ba-app-row',
            x_expand: true,
        });

        // Top row: Mute icon button | App title | Output route pill | Volume %
        const topRow = new St.BoxLayout({
            style_class: 'ba-app-top',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });

        this._icon = new St.Icon({
            gicon: entry.gicon,
            icon_size: 16,
            style_class: 'ba-app-icon',
        });
        this._muteBtn = new St.Button({
            style_class: 'ba-mute-btn',
            can_focus: true,
            accessible_name: `Silenciar ${entry.title}`,
            y_align: Clutter.ActorAlign.CENTER,
            child: this._icon,
        });
        this._muteBtn.connect('clicked', () => this._backend.toggleMute(this.stream));
        topRow.add_child(this._muteBtn);

        const nameCol = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            style_class: 'ba-app-name-col',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._titleLabel = new St.Label({
            text: entry.title,
            style_class: 'ba-app-title',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._titleLabel.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        nameCol.add_child(this._titleLabel);
        if (entry.subtitle) {
            this._subLabel = new St.Label({
                text: entry.subtitle,
                style_class: 'ba-app-sub',
            });
            this._subLabel.clutter_text.ellipsize = Pango.EllipsizeMode.END;
            nameCol.add_child(this._subLabel);
        }
        topRow.add_child(nameCol);

        // Optional output-route pill when >= 2 live outputs exist (and not event stream)
        this._routeBtn = null;
        this._routeIcon = null;
        this._routeLabel = null;
        if (!entry.isEvent && outputs.length > 1) {
            const routeBox = new St.BoxLayout({
                style_class: 'ba-route-inner',
                y_align: Clutter.ActorAlign.CENTER,
            });
            this._routeIcon = new St.Icon({
                icon_name: 'audio-speakers-symbolic',
                icon_size: 12,
            });
            this._routeLabel = new St.Label({
                text: '',
                style_class: 'ba-route-label',
                y_align: Clutter.ActorAlign.CENTER,
            });
            this._routeLabel.clutter_text.ellipsize = Pango.EllipsizeMode.END;
            routeBox.add_child(this._routeIcon);
            routeBox.add_child(this._routeLabel);

            this._routeBtn = new St.Button({
                style_class: 'ba-route-btn',
                can_focus: true,
                y_align: Clutter.ActorAlign.CENTER,
                accessible_name: `Trocar saída de áudio de ${entry.title}`,
                child: routeBox,
            });
            this._routeBtn.connect('clicked', () => this._cycleOutput());
            topRow.add_child(this._routeBtn);
        }

        this._pctLabel = new St.Label({
            text: '100%',
            style_class: 'ba-app-pct',
            y_align: Clutter.ActorAlign.CENTER,
        });
        topRow.add_child(this._pctLabel);
        this.actor.add_child(topRow);

        // Bottom row: Volume slider + Live VU level bar
        const bottomRow = new St.BoxLayout({
            style_class: 'ba-app-bottom',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });

        this._slider = new Slider.Slider(0);
        this._slider.maximum_value = maxLevel;
        this._slider.x_expand = true;
        this._slider.accessible_name = `Volume de ${entry.title}`;
        this._slider.add_style_class_name('ba-slider');
        this._sliderChangedId = this._slider.connect('notify::value', () => {
            if (this._syncing)
                return;
            this._backend.setStreamVolume(this.stream, this._slider.value, this._backend.getMaxNorm());
            this._updatePctLabel();
        });
        this._dragBeginId = this._slider.connect('drag-begin', () => {
            this._dragging = true;
        });
        this._dragEndId = this._slider.connect('drag-end', () => {
            this._dragging = false;
            this.syncFromStream();
        });
        bottomRow.add_child(this._slider);

        // Live VU meter track + animated fill
        this._vuTrack = new St.Widget({
            style_class: 'ba-vu-track',
            layout_manager: new Clutter.FixedLayout(),
            width: VU_WIDTH,
            height: 5,
            y_align: Clutter.ActorAlign.CENTER,
            clip_to_allocation: true,
        });
        this._vuFill = new St.Widget({
            style_class: 'ba-vu-fill',
            width: 0,
            height: 5,
        });
        this._vuTrack.add_child(this._vuFill);
        bottomRow.add_child(this._vuTrack);
        this.actor.add_child(bottomRow);

        this._signals.push(
            this.stream.connect('notify::volume', () => this.syncFromStream()),
            this.stream.connect('notify::is-muted', () => this.syncFromStream())
        );

        this.applyTheme(theme);
        this.syncFromStream();
    }

    _cycleOutput() {
        if (this._outputs.length < 2)
            return;
        const curIdx = this._outputs.findIndex(o => o.sinkIndex === this.entry.sinkIndex);
        const next = this._outputs[(curIdx + 1) % this._outputs.length];
        if (!next)
            return;
        this.entry.sinkIndex = next.sinkIndex;
        this._syncRoutePill();
        this._backend.moveStreamToSink(this.entry.index, next.sinkIndex, () => this._onRouteChanged?.());
    }

    updateOutputs(outputs, sinkIndex) {
        this._outputs = outputs;
        if (Number.isInteger(sinkIndex))
            this.entry.sinkIndex = sinkIndex;
        this._syncRoutePill();
    }

    setVuLevel(level) {
        if (!this._vuFill)
            return;
        if (this.stream.is_muted || this.stream.volume <= 0) {
            this._vuFill.width = 0;
            return;
        }
        const scaled = Math.min(1, Math.max(0, level));
        this._vuFill.width = Math.round(scaled * VU_WIDTH);
    }

    setMaxLevel(maxLevel) {
        this._maxLevel = maxLevel;
        this._slider.maximum_value = maxLevel;
        this.syncFromStream();
    }

    syncFromStream() {
        const maxNorm = this._backend.getMaxNorm();
        const muted = this.stream.is_muted;
        const norm = muted ? 0 : (this.stream.volume / maxNorm);

        if (!this._dragging) {
            this._syncing = true;
            this._slider.value = Math.min(this._maxLevel, Math.max(0, norm));
            this._syncing = false;
        }

        if (muted) {
            this._icon.gicon = new Gio.ThemedIcon({name: 'audio-volume-muted-symbolic'});
            this._vuFill.width = 0;
        } else {
            this._icon.gicon = this.entry.gicon;
        }

        this._syncColors();
        this._syncRoutePill();
        this._updatePctLabel();
    }

    _updatePctLabel() {
        if (this.stream.is_muted || this.stream.volume <= 0) {
            this._pctLabel.text = 'Mudo';
        } else {
            const pct = Math.round((this.stream.volume / this._backend.getMaxNorm()) * 100);
            this._pctLabel.text = `${pct}%`;
        }
    }

    _syncRoutePill() {
        if (!this._routeBtn || !this._routeLabel || !this._routeIcon)
            return;
        const matched = this._outputs.find(o => o.sinkIndex === this.entry.sinkIndex)
            || this._outputs.find(o => o.isDefault)
            || this._outputs[0];
        if (!matched)
            return;
        this._routeIcon.icon_name = matched.iconName;
        this._routeLabel.text = matched.label;
        const isCustom = !matched.isDefault;
        const t = this._theme;
        this._routeBtn.set_style(isCustom
            ? `background-color: ${t.pillActiveBg}; color: ${t.pillActiveFg}; border: 1px solid ${t.pillActiveBorder};`
            : `background-color: ${t.pillIdleBg}; color: ${t.inkMuted}; border: 1px solid ${t.cardBorder};`);
    }

    applyTheme(theme) {
        this._theme = theme;
        this.actor.set_style(
            `background-color: ${theme.cardBg}; border: 1px solid ${theme.cardBorder};`
        );
        this._vuTrack.set_style(`background-color: ${theme.trackBg};`);
        this._vuFill.set_style(`background-color: ${theme.barFill};`);
        this._slider.set_style(
            `-barlevel-background-color: ${theme.trackBg}; ` +
            `-barlevel-active-background-color: ${theme.barFill}; ` +
            `-barlevel-overdrive-color: ${theme.barFill}; ` +
            `-slider-handle-border-color: ${theme.barFill};`
        );
        this._syncColors();
        this._syncRoutePill();
    }

    _syncColors() {
        const t = this._theme;
        const muted = this.stream.is_muted;
        this._muteBtn.set_style(
            `background-color: ${muted ? t.muteBg : t.iconBg}; color: ${muted ? t.inkMuted : t.ink};`
        );
        this._titleLabel.set_style(
            `color: ${muted ? t.inkMuted : t.ink};`
        );
        if (this._subLabel)
            this._subLabel.set_style(`color: ${t.inkMuted};`);
        this._pctLabel.set_style(`color: ${muted ? t.inkMuted : t.ink};`);
    }

    destroy() {
        for (const id of this._signals)
            this.stream.disconnect(id);
        this._signals = [];
        if (this._sliderChangedId) {
            this._slider.disconnect(this._sliderChangedId);
            this._sliderChangedId = 0;
        }
        if (this._dragBeginId) {
            this._slider.disconnect(this._dragBeginId);
            this._dragBeginId = 0;
        }
        if (this._dragEndId) {
            this._slider.disconnect(this._dragEndId);
            this._dragEndId = 0;
        }
        this.actor.destroy();
    }
}

export class QuickAudioMixer {
    constructor() {
        this._destroyed = false;
        this._attached = false;
        this._retryId = 0;
        this._rebuildId = 0;
        this._tab = 'apps';
        this._rows = new Map(); // streamId -> AppMixerRow
        this._nativeItems = [];
        this._origSync = null;
        this._origHeaderTitle = null;
        this._menuOpenId = 0;
        this._ampSignalId = 0;
        this._themeSignalId = 0;

        this._soundSettings = new Gio.Settings({schema_id: 'org.gnome.desktop.sound'});
        this._paletteWatcher = new PaletteWatcher(pal => {
            this._palette = pal;
            this._applyTheme();
        }, 'Bocchi Audio');
        this._palette = this._paletteWatcher.palette;

        this._vu = new VuMonitor((streamIndex, level) => {
            for (const row of this._rows.values()) {
                if (row.entry.index === streamIndex) {
                    row.setVuLevel(level);
                    break;
                }
            }
        });

        this._tryAttach();
    }

    _tryAttach() {
        if (this._destroyed || this._attached)
            return;

        const qs = Main.panel.statusArea.quickSettings;
        const indicator = qs?._volumeOutput;
        const slider = indicator?.quickSettingsItems?.[0];
        const control = Volume.getMixerControl?.() ?? indicator?._control;

        if (!slider || !slider.menu || !control) {
            if (!this._retryId) {
                this._retryId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 400, () => {
                    this._retryId = 0;
                    this._tryAttach();
                    return GLib.SOURCE_REMOVE;
                });
            }
            return;
        }

        this._attached = true;
        this._slider = slider;
        this._menu = slider.menu;
        this._control = control;

        this._backend = new AudioBackend(control, () => this._scheduleRebuild());

        // Patch _sync() so the ">" arrow stays visible even with a single output device (fixes Img 1).
        this._origSync = slider._sync;
        slider._sync = () => {
            slider.visible = slider._shouldBeVisible();
            slider.menuEnabled = slider._shouldBeVisible();
        };
        slider._sync();

        // Save original menu header title and set concise "Áudio" title so tabs fit cleanly.
        this._origHeaderTitle = this._menu._headerTitle?.text ?? null;
        if (this._menu._headerTitle)
            this._menu._headerTitle.text = 'Áudio';

        // Capture native menu items (deviceSection, separator, Sound Settings) so we can toggle visibility cleanly.
        this._nativeItems = this._menu._getMenuItems();

        this._buildHeaderTabs();
        this._buildAppsSection();

        this._ampSignalId = this._soundSettings.connect(`changed::${ALLOW_AMPLIFIED_KEY}`,
            () => this._scheduleRebuild());
        this._themeSignalId = this._menu.box.connect('style-changed',
            () => this._applyTheme());

        this._menuOpenId = this._menu.connect('open-state-changed', (_menu, isOpen) => {
            if (isOpen) {
                this._onMenuOpened();
            } else {
                this._vu.stopAll();
            }
        });

        this._applyTheme();
        this._rebuildApps();
        this._applyTabVisibility();
    }

    _buildHeaderTabs() {
        this._tabWrap = new St.BoxLayout({
            style_class: 'ba-tabs',
            y_align: Clutter.ActorAlign.CENTER,
        });

        this._appsTabBtn = new St.Button({
            label: 'Apps',
            style_class: 'ba-tab-btn',
            can_focus: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._appsTabBtn.connect('clicked', () => this._setTab('apps'));

        this._outputsTabBtn = new St.Button({
            label: 'Saídas',
            style_class: 'ba-tab-btn',
            can_focus: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._outputsTabBtn.connect('clicked', () => this._setTab('outputs'));

        this._tabWrap.add_child(this._appsTabBtn);
        this._tabWrap.add_child(this._outputsTabBtn);

        const header = this._menu._header;
        const headerLayout = header?.layout_manager;
        const spacer = this._menu._headerSpacer;
        if (header && headerLayout && spacer) {
            const side = this._menu.actor.text_direction === Clutter.TextDirection.RTL
                ? Clutter.GridPosition.LEFT
                : Clutter.GridPosition.RIGHT;
            headerLayout.attach_next_to(this._tabWrap, spacer, side, 1, 1);
        } else {
            // Safe fallback if GNOME Shell header layout ever changes
            this._menu.box.insert_child_at_index(this._tabWrap, 1);
        }
    }

    _buildAppsSection() {
        this._appsSection = new PopupMenu.PopupMenuSection();
        this._appsContainer = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            style_class: 'ba-apps-list',
            x_expand: true,
        });
        this._appsSection.box.add_child(this._appsContainer);

        this._emptyState = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            style_class: 'ba-empty',
            x_expand: true,
            x_align: Clutter.ActorAlign.CENTER,
            visible: false,
        });
        this._emptyIcon = new St.Icon({
            icon_name: 'audio-volume-muted-symbolic',
            icon_size: 26,
            style_class: 'ba-empty-icon',
            x_align: Clutter.ActorAlign.CENTER,
        });
        this._emptyLabel = new St.Label({
            text: 'Nenhum aplicativo tocando áudio',
            style_class: 'ba-empty-label',
            x_align: Clutter.ActorAlign.CENTER,
        });
        this._emptyState.add_child(this._emptyIcon);
        this._emptyState.add_child(this._emptyLabel);
        this._appsSection.box.add_child(this._emptyState);

        this._menu.addMenuItem(this._appsSection, 0);
    }

    _computeTheme() {
        const pal = this._palette;
        let isLightBg = false;
        try {
            if (this._menu?.box) {
                const bg = this._menu.box.get_theme_node().get_background_color();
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
                lightBg: true,
                ink: '#101822',
                inkMuted: 'rgba(16, 24, 34, 0.68)',
                cardBg: 'rgba(16, 24, 34, 0.10)',
                cardBorder: 'rgba(16, 24, 34, 0.14)',
                iconBg: 'rgba(16, 24, 34, 0.12)',
                muteBg: 'rgba(16, 24, 34, 0.06)',
                trackBg: 'rgba(16, 24, 34, 0.22)',
                barFill: '#101822',
                tabTrackBg: 'rgba(16, 24, 34, 0.14)',
                tabActiveBg: '#101822',
                tabActiveFg: '#f8fafc',
                tabIdleFg: 'rgba(16, 24, 34, 0.72)',
                pillIdleBg: 'rgba(16, 24, 34, 0.10)',
                pillActiveBg: '#101822',
                pillActiveFg: '#f8fafc',
                pillActiveBorder: '#101822',
            };
        }

        const accent = pal?.accent || '#88bbe4';
        const onAccent = contrastOnHex(accent);
        const fg = pal?.fg || '#eef3f8';
        const muted = pal?.muted || '#9eb0c4';
        const deep = pal?.deep || '#171c24';
        return {
            lightBg: false,
            ink: fg,
            inkMuted: muted,
            cardBg: hexToRgbaCss(deep, 0.54),
            cardBorder: hexToRgbaCss(fg, 0.10),
            iconBg: hexToRgbaCss(accent, 0.18),
            muteBg: hexToRgbaCss(fg, 0.07),
            trackBg: hexToRgbaCss(fg, 0.18),
            barFill: accent,
            tabTrackBg: hexToRgbaCss(deep, 0.62),
            tabActiveBg: accent,
            tabActiveFg: onAccent,
            tabIdleFg: muted,
            pillIdleBg: hexToRgbaCss(fg, 0.08),
            pillActiveBg: hexToRgbaCss(accent, 0.26),
            pillActiveFg: fg,
            pillActiveBorder: hexToRgbaCss(accent, 0.62),
        };
    }

    _applyTheme() {
        if (!this._attached || this._destroyed)
            return;
        this._theme = this._computeTheme();
        const t = this._theme;

        this._tabWrap?.set_style(
            `background-color: ${t.tabTrackBg}; border: 1px solid ${t.cardBorder};`
        );
        this._syncTabButtons();

        this._emptyIcon?.set_style(`color: ${t.inkMuted};`);
        this._emptyLabel?.set_style(`color: ${t.inkMuted};`);
        for (const row of this._rows.values())
            row.applyTheme(t);
    }

    _syncTabButtons() {
        if (!this._appsTabBtn || !this._outputsTabBtn || !this._theme)
            return;
        const t = this._theme;
        const appCount = this._rows.size;
        const outCount = this._slider?._deviceItems?.size ?? 0;

        this._appsTabBtn.label = appCount > 0 ? `Apps (${appCount})` : 'Apps';
        this._outputsTabBtn.label = outCount > 0 ? `Saídas (${outCount})` : 'Saídas';

        const activeCss = `background-color: ${t.tabActiveBg}; color: ${t.tabActiveFg}; font-weight: 700;`;
        const idleCss = `background-color: transparent; color: ${t.tabIdleFg}; font-weight: 600;`;
        this._appsTabBtn.set_style(this._tab === 'apps' ? activeCss : idleCss);
        this._outputsTabBtn.set_style(this._tab === 'outputs' ? activeCss : idleCss);
    }

    _onMenuOpened() {
        this._applyTheme();
        const streams = this._backend.getAppStreams();
        // Smart default: open "Apps" whenever at least one real app is playing, else "Saídas".
        const hasRealApp = streams.some(s => !s.isEvent);
        this._tab = hasRealApp ? 'apps' : 'outputs';
        this._rebuildApps();
        this._applyTabVisibility();
        this._backend.refreshRouting(() => {
            if (!this._destroyed && this._menu?.isOpen)
                this._syncRowRouting();
        });
    }

    _setTab(tab) {
        if (this._tab === tab)
            return;
        this._tab = tab;
        this._applyTabVisibility();
        if (tab === 'apps' && this._menu?.isOpen) {
            this._backend.refreshRouting(() => {
                if (!this._destroyed && this._menu?.isOpen)
                    this._syncRowRouting();
            });
        }
    }

    _applyTabVisibility() {
        if (!this._attached)
            return;
        const showApps = this._tab === 'apps';
        this._appsSection.actor.visible = showApps;
        for (const item of this._nativeItems) {
            if (item?.actor)
                item.actor.visible = !showApps;
        }
        this._syncTabButtons();
        this._syncVuMonitors();
    }

    _syncVuMonitors() {
        if (!this._menu?.isOpen || this._tab !== 'apps') {
            this._vu.stopAll();
            return;
        }
        const indices = [];
        for (const row of this._rows.values()) {
            if (!row.entry.isEvent)
                indices.push(row.entry.index);
        }
        this._vu.sync(indices);
    }

    _scheduleRebuild() {
        if (this._destroyed || this._rebuildId)
            return;
        this._rebuildId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 80, () => {
            this._rebuildId = 0;
            if (!this._destroyed && this._attached) {
                this._rebuildApps();
                if (this._menu?.isOpen && this._tab === 'apps') {
                    this._backend.refreshRouting(() => {
                        if (!this._destroyed && this._menu?.isOpen)
                            this._syncRowRouting();
                    });
                }
            }
            return GLib.SOURCE_REMOVE;
        });
    }

    _getMaxLevel() {
        const amplified = this._soundSettings.get_boolean(ALLOW_AMPLIFIED_KEY);
        return amplified
            ? (this._backend.getMaxAmplified() / this._backend.getMaxNorm())
            : 1.0;
    }

    _rebuildApps() {
        const streams = this._backend.getAppStreams();
        const outputs = this._backend.getLiveOutputs(this._slider);
        const maxLevel = this._getMaxLevel();
        const theme = this._theme || this._computeTheme();
        const nextIds = new Set(streams.map(s => s.id));

        // Remove disappeared streams
        for (const [id, row] of this._rows) {
            if (!nextIds.has(id)) {
                row.destroy();
                this._rows.delete(id);
            }
        }

        // Update existing or append new streams (keeps active drag gestures intact!)
        const outputsChangedKey = outputs.map(o => `${o.sinkIndex}:${o.isDefault}`).join(',');
        const rebuildForOutputs = outputsChangedKey !== this._lastOutputsKey;
        this._lastOutputsKey = outputsChangedKey;

        if (rebuildForOutputs) {
            for (const row of this._rows.values())
                row.destroy();
            this._rows.clear();
        }

        for (const entry of streams) {
            const existing = this._rows.get(entry.id);
            if (existing) {
                existing.updateOutputs(outputs, entry.sinkIndex);
                existing.setMaxLevel(maxLevel);
            } else {
                const row = new AppMixerRow(entry, this._backend, outputs, theme, maxLevel, () => {
                    if (!this._destroyed)
                        this._syncRowRouting();
                });
                this._rows.set(entry.id, row);
                this._appsContainer.add_child(row.actor);
            }
        }

        const empty = this._rows.size === 0;
        this._appsContainer.visible = !empty;
        this._emptyState.visible = empty;
        this._syncTabButtons();
        this._syncVuMonitors();
    }

    _syncRowRouting() {
        const streams = this._backend.getAppStreams();
        const outputs = this._backend.getLiveOutputs(this._slider);
        const byId = new Map(streams.map(s => [s.id, s]));
        for (const [id, row] of this._rows) {
            const fresh = byId.get(id);
            if (fresh)
                row.updateOutputs(outputs, fresh.sinkIndex);
        }
    }

    destroy() {
        this._destroyed = true;
        if (this._retryId) {
            GLib.Source.remove(this._retryId);
            this._retryId = 0;
        }
        if (this._rebuildId) {
            GLib.Source.remove(this._rebuildId);
            this._rebuildId = 0;
        }
        this._vu.destroy();
        if (this._ampSignalId) {
            this._soundSettings.disconnect(this._ampSignalId);
            this._ampSignalId = 0;
        }
        if (this._themeSignalId && this._menu?.box) {
            this._menu.box.disconnect(this._themeSignalId);
            this._themeSignalId = 0;
        }
        if (this._menuOpenId && this._menu) {
            this._menu.disconnect(this._menuOpenId);
            this._menuOpenId = 0;
        }

        for (const row of this._rows.values())
            row.destroy();
        this._rows.clear();

        if (this._appsSection) {
            this._appsSection.destroy();
            this._appsSection = null;
        }
        if (this._tabWrap) {
            this._tabWrap.destroy();
            this._tabWrap = null;
        }

        // Restore native Quick Settings Output menu cleanly
        for (const item of this._nativeItems) {
            if (item?.actor)
                item.actor.visible = true;
        }
        this._nativeItems = [];

        if (this._menu?._headerTitle && this._origHeaderTitle !== null)
            this._menu._headerTitle.text = this._origHeaderTitle;

        if (this._slider && this._origSync) {
            this._slider._sync = this._origSync;
            this._origSync = null;
            this._slider._sync();
        }

        this._backend?.destroy();
        this._backend = null;
        this._paletteWatcher?.destroy();
        this._paletteWatcher = null;
        this._soundSettings = null;
        this._slider = null;
        this._menu = null;
        this._control = null;
    }
}
