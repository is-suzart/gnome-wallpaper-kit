import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Pango from 'gi://Pango';
import Shell from 'gi://Shell';
import St from 'gi://St';

import {AppMenu} from 'resource:///org/gnome/shell/ui/appMenu.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

import {GlassSurface} from '../../bento/glassSurface.js';
import {bindTactileButton} from '../../bento/tactile.js';
import {contrastOnHex, hexToRgbaCss} from '../../palette.js';
import {coversDesktop} from '../carousel/live/monitors.js';

const EDGE_MARGIN = 10;
const EDGE_TRIGGER_THICKNESS = 4;
const SLIDE_MS = 210;
const HIDE_GRACE_MS = 380;

const LAUNCHER_PRESETS = {
    grid: 'view-app-grid-symbolic',
    star: 'starred-symbolic',
    flower: 'emoji-nature-symbolic',
    distro: 'distributor-logo-symbolic',
};

function animationsEnabled() {
    try {
        return St.Settings.get().enable_animations !== false;
    } catch {
        return true;
    }
}

function rectsOverlap(a, b) {
    return a.x < b.x + b.width && b.x < a.x + a.width &&
        a.y < b.y + b.height && b.y < a.y + a.height;
}

function resolveLauncherGIcon(iconMode, customPath) {
    if (iconMode === 'custom' && customPath && GLib.file_test(customPath, GLib.FileTest.IS_REGULAR)) {
        return {
            gicon: new Gio.FileIcon({file: Gio.File.new_for_path(customPath)}),
            symbolic: customPath.toLowerCase().endsWith('-symbolic.svg'),
        };
    }
    const name = LAUNCHER_PRESETS[iconMode] || LAUNCHER_PRESETS.grid;
    const fallbacks = iconMode === 'distro'
        ? [name, 'start-here-symbolic', 'view-app-grid-symbolic']
        : [name, 'view-app-grid-symbolic'];
    return {
        gicon: Gio.ThemedIcon.new_from_names(fallbacks),
        symbolic: true,
    };
}

export class DockBar {
    constructor({
        monitorIndex,
        settings,
        palette,
        previewPopover,
        onOpenTweaks,
        onOpenMediaTab,
        onAppsChanged,
        onGeometryChanged,
    }) {
        this._monitorIndex = monitorIndex;
        this._settings = settings;
        this._palette = palette;
        this._preview = previewPopover;
        this._onOpenTweaks = onOpenTweaks;
        this._onOpenMediaTab = onOpenMediaTab;
        this._onAppsChanged = onAppsChanged;
        this._onGeometryChanged = onGeometryChanged;

        this._destroyed = false;
        this._revealed = true;
        this._dockHovered = false;
        this._menuOpen = false;
        this._hideTimerId = 0;
        this._layoutIdleId = 0;

        this._itemEntries = [];
        this._hoveredIndex = -1;
        this._activeAppId = null;
        this._appsData = [];
        this._mediaPlayer = null;
        this._restingRect = {x: 0, y: 0, width: 0, height: 0};

        this._menuManager = new PopupMenu.PopupMenuManager(Main.layoutManager.dummyCursor);
        this._activeMenu = null;

        this._buildActors();
        this.applyPalette(palette);
    }

    get _position() {
        return this._settings.get_string('position') || 'bottom';
    }

    get _isVertical() {
        const pos = this._position;
        return pos === 'left' || pos === 'right';
    }

    get _visibilityMode() {
        return this._settings.get_string('visibility-mode') || 'intellihide';
    }

    get _mediaMode() {
        return this._settings.get_string('media-mode') || 'embedded';
    }

    get _hoverStyle() {
        return this._settings.get_string('hover-style') || 'bento';
    }

    get _monitor() {
        return Main.layoutManager.monitors[this._monitorIndex] ?? Main.layoutManager.primaryMonitor;
    }

    _buildActors() {
        const vertical = this._isVertical;
        const isAlways = this._visibilityMode === 'always';
        this._chrome = new St.Widget({
            layout_manager: new Clutter.BinLayout(),
            style_class: 'bd-chrome',
            reactive: false,
        });

        this._row = new St.BoxLayout({
            orientation: vertical ? Clutter.Orientation.VERTICAL : Clutter.Orientation.HORIZONTAL,
            style_class: vertical ? 'bd-row-vertical' : 'bd-row-horizontal',
            reactive: true,
            track_hover: true,
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._rowHoverId = this._row.connect('notify::hover', () => {
            if (this._destroyed)
                return;
            this._dockHovered = this._row.hover;
            if (this._dockHovered) {
                this._cancelHideTimer();
                this.syncVisibility();
            } else {
                this._scheduleHideCheck();
            }
        });
        this._rowAllocId = this._row.connect('notify::allocation', () => this._scheduleLayout());

        // Main Glass Bento Dock Capsule (Apps + optional Embedded Media + optional Launcher)
        this._mainHost = new St.Widget({
            layout_manager: new Clutter.BinLayout(),
            style_class: 'bd-glass-host',
        });
        this._mainSurface = new St.BoxLayout({
            orientation: vertical ? Clutter.Orientation.VERTICAL : Clutter.Orientation.HORIZONTAL,
            style_class: vertical ? 'bd-capsule-v' : 'bd-capsule-h',
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._mainHost.add_child(this._mainSurface);
        this._mainGlass = new GlassSurface({
            surface: this._mainSurface,
            host: this._mainHost,
            radius: 20,
            blurRadius: 34,
            alphaDark: 0.62,
            alphaOled: 0.78,
            alphaLight: 0.84,
        });

        // Unified Apps container (ZERO divider between pinned and unpinned!)
        this._appsBox = new St.BoxLayout({
            orientation: vertical ? Clutter.Orientation.VERTICAL : Clutter.Orientation.HORIZONTAL,
            style_class: vertical ? 'bd-apps-v' : 'bd-apps-h',
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
        });

        // Launcher button (start / end / hidden)
        this._launcherBtn = this._createLauncherButton();

        // Embedded media pill (inside main capsule when media-mode === 'embedded')
        this._embeddedMedia = this._createMediaWidget(true);

        // Assemble slots inside main surface
        this._mainSurface.add_child(this._appsBox);
        this._mainSurface.add_child(this._embeddedMedia.actor);
        this._mainSurface.add_child(this._launcherBtn);

        this._row.add_child(this._mainHost);

        // Companion floating Media Capsule (when media-mode === 'capsule')
        this._mediaHost = new St.Widget({
            layout_manager: new Clutter.BinLayout(),
            style_class: 'bd-glass-host',
            x_align: vertical ? Clutter.ActorAlign.FILL : Clutter.ActorAlign.CENTER,
            y_align: vertical ? Clutter.ActorAlign.CENTER : Clutter.ActorAlign.FILL,
            visible: false,
        });
        this._capsuleMedia = this._createMediaWidget(false);
        this._mediaHost.add_child(this._capsuleMedia.actor);
        this._mediaGlass = new GlassSurface({
            surface: this._capsuleMedia.actor,
            host: this._mediaHost,
            radius: 20,
            blurRadius: 34,
            alphaDark: 0.62,
            alphaOled: 0.78,
            alphaLight: 0.84,
        });
        this._row.add_child(this._mediaHost);

        this._chrome.add_child(this._row);

        Main.layoutManager.addChrome(this._chrome, {
            affectsStruts: isAlways,
            trackFullscreen: true,
        });

        // Thin invisible edge-trigger strip for intellihide reveal
        this._edgeTrigger = new St.Widget({
            reactive: true,
            track_hover: true,
            visible: this._visibilityMode === 'intellihide',
        });
        this._edgeTrigger.connect('enter-event', () => {
            if (this._visibilityMode === 'intellihide' && !this._revealed) {
                this._cancelHideTimer();
                this._setRevealed(true, true);
            }
            return Clutter.EVENT_PROPAGATE;
        });
        Main.layoutManager.addChrome(this._edgeTrigger, {
            affectsStruts: false,
            trackFullscreen: true,
        });

        this._syncLauncherSlot();
        this._syncMediaWidgets();
        this._scheduleLayout();
    }

    _createLauncherButton() {
        const btn = bindTactileButton(new St.Button({
            style_class: 'bd-launcher-btn',
            can_focus: true,
            track_hover: true,
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
            accessible_name: 'Todos os aplicativos',
        }), {hoverScale: 1.07, pressScale: 0.93});

        this._launcherIcon = new St.Icon({
            icon_size: 18,
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
        });
        btn.set_child(this._launcherIcon);

        btn.connect('button-press-event', (_actor, event) => {
            const button = event.get_button();
            if (button === 3) {
                this._preview?.hideNow();
                this._onOpenTweaks?.();
                return Clutter.EVENT_STOP;
            }
            return Clutter.EVENT_PROPAGATE;
        });
        btn.connect('clicked', () => {
            this._preview?.hideNow();
            if (Main.overview.visible) {
                const showAppsBtn = Main.overview.dash?.showAppsButton;
                if (showAppsBtn)
                    showAppsBtn.checked = !showAppsBtn.checked;
                else
                    Main.overview.hide();
            } else {
                Main.overview.showApps();
            }
        });
        btn.connect('notify::hover', () => {
            this._styleLauncher();
            if (btn.hover) {
                this._preview?.scheduleShow({
                    anchor: btn,
                    position: this._position,
                    monitor: this._monitor,
                    title: 'Aplicativos',
                    subtitle: 'Clique direito para ajustes do Dock',
                    app: null,
                    windows: [],
                    showPreviews: false,
                });
            } else {
                this._preview?.scheduleHide();
            }
        });

        return btn;
    }

    _createMediaWidget(embedded) {
        const vertical = this._isVertical;
        const styleClass = embedded
            ? (vertical ? 'bd-media-embedded-v' : 'bd-media-embedded-h')
            : (vertical ? 'bd-media-capsule-v' : 'bd-media-capsule-h');

        const actor = new St.BoxLayout({
            orientation: vertical ? Clutter.Orientation.VERTICAL : Clutter.Orientation.HORIZONTAL,
            style_class: styleClass,
            x_align: !embedded && vertical ? Clutter.ActorAlign.FILL : Clutter.ActorAlign.CENTER,
            y_align: !embedded && !vertical ? Clutter.ActorAlign.FILL : Clutter.ActorAlign.CENTER,
            x_expand: !embedded && vertical,
            y_expand: !embedded && !vertical,
            visible: false,
        });

        const artSize = embedded ? 30 : 34;
        const artIcon = new St.Icon({
            icon_name: 'audio-x-generic-symbolic',
            icon_size: embedded ? 14 : 16,
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
        });
        const artBox = new St.Bin({
            style_class: 'bd-media-art',
            width: artSize,
            height: artSize,
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
            clip_to_allocation: true,
            child: artIcon,
        });

        let titleLbl = null;
        let artistLbl = null;
        const infoBtn = new St.Button({
            style_class: 'bd-media-info-btn',
            can_focus: true,
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
            accessible_name: 'Abrir controles de mídia',
        });
        infoBtn.connect('clicked', () => {
            this._preview?.hideNow();
            this._onOpenMediaTab?.();
        });

        if (vertical) {
            infoBtn.set_child(artBox);
            infoBtn.connect('notify::hover', () => {
                if (infoBtn.hover && this._mediaPlayer?.title) {
                    this._preview?.scheduleShow({
                        anchor: infoBtn,
                        position: this._position,
                        monitor: this._monitor,
                        title: this._mediaPlayer.title,
                        subtitle: this._mediaPlayer.artist || this._mediaPlayer.identity || '',
                        app: null,
                        windows: [],
                        showPreviews: false,
                    });
                } else {
                    this._preview?.scheduleHide();
                }
            });
            actor.add_child(infoBtn);
        } else {
            const infoRow = new St.BoxLayout({
                style: 'spacing: 7px;',
                y_align: Clutter.ActorAlign.CENTER,
            });
            infoRow.add_child(artBox);

            const textCol = new St.BoxLayout({
                orientation: Clutter.Orientation.VERTICAL,
                style_class: 'bd-media-text',
                y_align: Clutter.ActorAlign.CENTER,
            });
            titleLbl = new St.Label({text: '', style_class: 'bd-media-title'});
            titleLbl.clutter_text.ellipsize = Pango.EllipsizeMode.END;
            artistLbl = new St.Label({text: '', style_class: 'bd-media-artist'});
            artistLbl.clutter_text.ellipsize = Pango.EllipsizeMode.END;
            textCol.add_child(titleLbl);
            textCol.add_child(artistLbl);
            infoRow.add_child(textCol);

            infoBtn.set_child(infoRow);
            actor.add_child(infoBtn);
        }

        const playSize = embedded ? 28 : 30;
        const playIcon = new St.Icon({
            icon_name: 'media-playback-start-symbolic',
            icon_size: 13,
        });
        const playBtn = bindTactileButton(new St.Button({
            style_class: 'bd-media-play',
            width: playSize,
            height: playSize,
            can_focus: true,
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
            accessible_name: 'Reproduzir ou pausar',
            child: playIcon,
        }), {hoverScale: 1.09, pressScale: 0.90});
        playBtn.connect('clicked', () => this._mediaPlayer?.playPause());
        actor.add_child(playBtn);

        return {actor, artBox, artIcon, titleLbl, artistLbl, playBtn, playIcon, embedded};
    }

    _syncLauncherSlot() {
        const pos = this._settings.get_string('launcher-position') || 'end';
        const iconMode = this._settings.get_string('launcher-icon') || 'grid';
        const customPath = this._settings.get_string('launcher-custom-icon') || '';
        const {gicon, symbolic} = resolveLauncherGIcon(iconMode, customPath);

        this._launcherSymbolic = symbolic;
        this._launcherIcon.set_gicon(gicon);

        const baseSize = this._effectiveIconSize();
        const btnSize = Math.max(34, baseSize + 2);
        this._launcherBtn.set_size(btnSize, btnSize);
        this._launcherIcon.set_icon_size(symbolic ? Math.round(btnSize * 0.44) : Math.round(btnSize * 0.66));

        if (pos === 'hidden') {
            this._launcherBtn.visible = false;
        } else {
            this._launcherBtn.visible = true;
            if (pos === 'start')
                this._mainSurface.set_child_at_index(this._launcherBtn, 0);
            else
                this._mainSurface.set_child_above_sibling(this._launcherBtn, null);
        }
        this._styleLauncher();
    }

    _styleLauncher() {
        const pal = this._palette;
        if (!pal || !this._launcherBtn)
            return;
        const hovered = this._launcherBtn.hover;
        const bg = hexToRgbaCss(pal.accent, hovered ? (pal.light ? 0.30 : 0.28) : (pal.light ? 0.20 : 0.19));
        const border = hexToRgbaCss(pal.accent, hovered ? 0.55 : 0.34);
        this._launcherBtn.set_style(`background-color: ${bg}; border: 1px solid ${border};`);
        this._launcherIcon.set_style(this._launcherSymbolic ? `color: ${pal.accent};` : null);
    }

    _effectiveIconSize() {
        const base = Math.max(28, Math.min(60, this._settings.get_int('icon-size') || 42));
        const count = Math.max(1, this._appsData.length);
        const monitor = this._monitor;
        if (!monitor)
            return base;
        const vertical = this._isVertical;
        const hasMedia = Boolean(this._mediaPlayer?.title) && this._mediaMode !== 'off';
        const mediaReserve = hasMedia ? (vertical ? 78 : 210) : 0;
        const launcherReserve = this._settings.get_string('launcher-position') === 'hidden' ? 0 : (base + 14);
        const maxSpan = vertical
            ? Math.round(monitor.height * 0.80) - mediaReserve - launcherReserve - 24
            : Math.round(monitor.width * 0.86) - mediaReserve - launcherReserve - 24;
        const perSlot = base + 12;
        if (count * perSlot <= maxSpan)
            return base;
        const shrunk = Math.floor(maxSpan / count) - 12;
        return Math.max(26, Math.min(base, shrunk));
    }

    updateApps(appsData, activeAppId) {
        this._appsData = appsData || [];
        this._activeAppId = activeAppId;
        this._rebuildAppItems();
        this._syncLauncherSlot();
        this._scheduleLayout();
    }

    updateFocus(activeAppId) {
        if (this._activeAppId === activeAppId)
            return;
        this._activeAppId = activeAppId;
        this._syncAllItemStyles(true);
    }

    updateMedia(player) {
        this._mediaPlayer = player && player.title ? player : null;
        this._syncMediaWidgets();
        this._scheduleLayout();
    }

    _syncMediaWidgets() {
        const mode = this._mediaMode;
        const player = this._mediaPlayer;
        const hasMedia = Boolean(player && player.title);

        const showEmbedded = hasMedia && mode === 'embedded';
        const showCapsule = hasMedia && mode === 'capsule';

        this._embeddedMedia.actor.visible = showEmbedded;
        this._mediaHost.visible = showCapsule;
        this._capsuleMedia.actor.visible = showCapsule;
        this._mediaGlass?.setActive(showCapsule && this._revealed);

        if (showEmbedded)
            this._fillMediaWidget(this._embeddedMedia, player);
        if (showCapsule)
            this._fillMediaWidget(this._capsuleMedia, player);
    }

    _fillMediaWidget(widget, player) {
        const pal = this._palette;
        if (widget.titleLbl)
            widget.titleLbl.text = player.title || '';
        if (widget.artistLbl) {
            widget.artistLbl.text = player.artist || player.identity || '';
            widget.artistLbl.visible = Boolean(widget.artistLbl.text);
        }
        widget.playIcon.icon_name = player.status === 'Playing'
            ? 'media-playback-pause-symbolic'
            : 'media-playback-start-symbolic';

        const artUrl = player.artUrl || '';
        if (artUrl.startsWith('file://')) {
            const path = GLib.filename_from_uri(artUrl)[0];
            if (path && GLib.file_test(path, GLib.FileTest.IS_REGULAR)) {
                widget.artIcon.visible = false;
                widget.artBox.set_style(
                    `background-image: url("${artUrl}"); background-size: cover; border-radius: 10px;`
                );
            } else {
                this._styleDefaultArt(widget, pal);
            }
        } else {
            this._styleDefaultArt(widget, pal);
        }

        this._styleMediaWidget(widget);
    }

    _styleDefaultArt(widget, pal) {
        widget.artIcon.visible = true;
        if (!pal)
            return;
        widget.artBox.set_style(
            `background-color: ${hexToRgbaCss(pal.accent, 0.24)}; border-radius: 10px;`
        );
        widget.artIcon.set_style(`color: ${pal.accent};`);
    }

    _styleMediaWidget(widget) {
        const pal = this._palette;
        if (!pal || !widget)
            return;
        if (widget.embedded) {
            widget.actor.set_style(
                `background-color: ${hexToRgbaCss(pal.accent, pal.light ? 0.16 : 0.14)}; ` +
                `border: 1px solid ${hexToRgbaCss(pal.accent, 0.28)};`
            );
        } else {
            this._mediaGlass?.applyPalette(pal);
            const cur = widget.actor.get_style() || '';
            const rim = hexToRgbaCss(pal.accent, pal.light ? 0.48 : 0.52);
            widget.actor.set_style(`${cur} border: 1.5px solid ${rim};`);
        }
        if (widget.titleLbl)
            widget.titleLbl.set_style(`color: ${pal.fg};`);
        if (widget.artistLbl)
            widget.artistLbl.set_style(`color: ${pal.muted};`);
        widget.playBtn.set_style(
            `background-color: ${pal.accent}; color: ${contrastOnHex(pal.accent)};`
        );
        if (widget.artIcon.visible)
            this._styleDefaultArt(widget, pal);
    }

    _rebuildAppItems() {
        this._appsBox.destroy_all_children();
        this._itemEntries = [];
        this._hoveredIndex = -1;

        const iconSize = this._effectiveIconSize();
        const slotW = iconSize + 10;
        const slotH = iconSize + 10;
        const showBadges = this._settings.get_boolean('show-badges');
        const vertical = this._isVertical;

        for (let idx = 0; idx < this._appsData.length; idx++) {
            const data = this._appsData[idx];
            const {app, windows, unread} = data;
            const appId = app.get_id();

            const btn = new St.Button({
                style_class: 'bd-item-btn',
                width: slotW,
                height: slotH,
                can_focus: true,
                track_hover: true,
                accessible_name: app.get_name() || appId,
            });
            btn.set_pivot_point(0.5, 0.5);

            const stack = new St.Widget({
                layout_manager: new Clutter.BinLayout(),
                style_class: 'bd-item-stack',
                width: slotW,
                height: slotH,
                x_expand: true,
                y_expand: true,
            });

            const iconActor = app.create_icon_texture(iconSize);
            const iconWrap = new St.Bin({
                x_align: Clutter.ActorAlign.CENTER,
                y_align: Clutter.ActorAlign.CENTER,
                x_expand: true,
                y_expand: true,
                style: vertical
                    ? (this._position === 'left' ? 'padding-left: 5px;' : 'padding-right: 5px;')
                    : 'padding-bottom: 5px;',
                child: iconActor,
            });
            stack.add_child(iconWrap);

            // Running / focused OKLCH indicator pill
            const indicator = new St.Widget({
                style_class: 'bd-indicator',
                x_align: vertical
                    ? (this._position === 'left' ? Clutter.ActorAlign.START : Clutter.ActorAlign.END)
                    : Clutter.ActorAlign.CENTER,
                y_align: vertical ? Clutter.ActorAlign.CENTER : Clutter.ActorAlign.END,
                x_expand: true,
                y_expand: true,
            });
            if (vertical)
                indicator.set_style('margin: 0 2px;');
            else
                indicator.set_style('margin-bottom: 1px;');
            stack.add_child(indicator);

            // Unread notification badge (top-right corner)
            let badge = null;
            if (showBadges && unread > 0) {
                badge = new St.Widget({
                    style_class: 'bd-badge',
                    x_align: Clutter.ActorAlign.END,
                    y_align: Clutter.ActorAlign.START,
                    x_expand: true,
                    y_expand: true,
                });
                stack.add_child(badge);
            }

            btn.set_child(stack);

            const entry = {
                idx,
                app,
                appId,
                windows,
                unread,
                btn,
                iconWrap,
                indicator,
                badge,
            };

            btn.connect('notify::hover', () => {
                if (btn.hover) {
                    this._hoveredIndex = entry.idx;
                    this._applyHoverPhysics();
                    this._showAppHover(entry);
                } else {
                    if (this._hoveredIndex === entry.idx) {
                        this._hoveredIndex = -1;
                        this._applyHoverPhysics();
                    }
                    this._preview?.scheduleHide();
                }
                this._styleItem(entry, true);
            });

            btn.connect('button-press-event', (_a, event) => {
                const button = event.get_button();
                if (button === 2) {
                    this._preview?.hideNow();
                    try {
                        app.open_new_window(-1);
                    } catch {
                        app.activate();
                    }
                    return Clutter.EVENT_STOP;
                }
                if (button === 3) {
                    this._preview?.hideNow();
                    this._openAppMenu(entry);
                    return Clutter.EVENT_STOP;
                }
                return Clutter.EVENT_PROPAGATE;
            });

            btn.connect('clicked', () => {
                this._preview?.hideNow();
                this._activateApp(entry);
            });

            btn.connect('scroll-event', (_a, event) => {
                const dir = event.get_scroll_direction();
                if (dir !== Clutter.ScrollDirection.UP && dir !== Clutter.ScrollDirection.DOWN)
                    return Clutter.EVENT_PROPAGATE;
                if (entry.windows.length < 2)
                    return Clutter.EVENT_PROPAGATE;
                const focused = global.display.focus_window;
                const curIdx = entry.windows.indexOf(focused);
                const step = dir === Clutter.ScrollDirection.UP ? -1 : 1;
                const nextIdx = (curIdx + step + entry.windows.length) % entry.windows.length;
                Main.activateWindow(entry.windows[nextIdx]);
                return Clutter.EVENT_STOP;
            });

            this._itemEntries.push(entry);
            this._appsBox.add_child(btn);
        }

        this._syncAllItemStyles(false);
    }

    _activateApp(entry) {
        const wins = entry.windows;
        if (!wins.length) {
            if (Main.overview.visible)
                Main.overview.hide();
            entry.app.activate();
            return;
        }
        const focused = global.display.focus_window;
        const curIdx = wins.indexOf(focused);
        if (Main.overview.visible) {
            Main.overview.hide();
            Main.activateWindow(wins[0]);
            return;
        }
        if (curIdx >= 0 && wins.length > 1) {
            Main.activateWindow(wins[(curIdx + 1) % wins.length]);
        } else if (curIdx === 0 && wins.length === 1 && !wins[0].minimized) {
            wins[0].minimize();
        } else {
            Main.activateWindow(wins[0]);
        }
    }

    _showAppHover(entry) {
        if (this._menuOpen)
            return;
        const showPreviews = this._settings.get_boolean('window-previews');
        const firstWin = entry.windows[0];
        let subtitle = '';
        if (entry.windows.length > 1)
            subtitle = `${entry.windows.length} janelas abertas`;
        else if (firstWin)
            subtitle = (firstWin.get_title() || '').trim();

        this._preview?.scheduleShow({
            anchor: entry.btn,
            position: this._position,
            monitor: this._monitor,
            title: entry.app.get_name() || entry.appId,
            subtitle,
            app: entry.app,
            windows: entry.windows,
            showPreviews,
        });
    }

    _openAppMenu(entry) {
        this._closeAppMenu();
        const side = this._position === 'left'
            ? St.Side.LEFT
            : (this._position === 'right' ? St.Side.RIGHT : St.Side.BOTTOM);
        try {
            const menu = new AppMenu(entry.btn, side, {
                favoritesSection: true,
                showSingleWindows: true,
            });
            menu.setApp(entry.app);
            Main.uiGroup.add_child(menu.actor);
            menu.actor.hide();
            this._menuManager.addMenu(menu);
            this._activeMenu = menu;
            menu.connect('open-state-changed', (_m, isOpen) => {
                this._menuOpen = isOpen;
                if (isOpen) {
                    this._cancelHideTimer();
                } else {
                    GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                        if (this._activeMenu === menu)
                            this._closeAppMenu();
                        this._scheduleHideCheck();
                        return GLib.SOURCE_REMOVE;
                    });
                }
            });
            menu.open(true);
        } catch (error) {
            console.warn(`Bocchi Dock (AppMenu): ${error.message}`);
        }
    }

    _closeAppMenu() {
        if (!this._activeMenu)
            return;
        const menu = this._activeMenu;
        this._activeMenu = null;
        this._menuOpen = false;
        try {
            this._menuManager.removeMenu(menu);
            menu.destroy();
        } catch {
            /* Already disposed. */
        }
    }

    _applyHoverPhysics() {
        const style = this._hoverStyle;
        const animate = animationsEnabled();
        const vertical = this._isVertical;
        const liftSign = this._position === 'left' ? 1 : -1;

        for (const entry of this._itemEntries) {
            let scale = 1.0;
            let shift = 0;

            if (this._hoveredIndex >= 0) {
                const dist = Math.abs(entry.idx - this._hoveredIndex);
                if (style === 'wave') {
                    if (dist === 0) {
                        scale = 1.18;
                        shift = 4 * liftSign;
                    } else if (dist === 1) {
                        scale = 1.08;
                        shift = 2 * liftSign;
                    }
                } else if (style === 'bento' && dist === 0) {
                    scale = 1.07;
                    shift = 3 * liftSign;
                }
            }

            const tx = vertical ? shift : 0;
            const ty = vertical ? 0 : shift;
            entry.btn.remove_all_transitions();
            if (animate) {
                entry.btn.ease({
                    scale_x: scale,
                    scale_y: scale,
                    translation_x: tx,
                    translation_y: ty,
                    duration: 150,
                    mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                });
            } else {
                entry.btn.set_scale(scale, scale);
                entry.btn.translation_x = tx;
                entry.btn.translation_y = ty;
            }
        }
    }

    _syncAllItemStyles(animate = false) {
        for (const entry of this._itemEntries)
            this._styleItem(entry, animate);
    }

    _styleItem(entry, animate = false) {
        const pal = this._palette;
        if (!pal)
            return;
        const isFocused = entry.appId === this._activeAppId && entry.windows.length > 0;
        const isRunning = entry.windows.length > 0;
        const hovered = entry.btn.hover;

        let bg = 'transparent';
        if (hovered)
            bg = hexToRgbaCss(pal.accent, isFocused ? 0.24 : 0.16);
        else if (isFocused)
            bg = hexToRgbaCss(pal.accent, 0.13);
        entry.btn.set_style(`background-color: ${bg};`);

        // Morphing OKLCH indicator dot (5px) <-> focused pill (15px)
        const vertical = this._isVertical;
        const targetW = vertical ? (isRunning ? 4 : 0) : (isFocused ? 15 : (isRunning ? 5 : 0));
        const targetH = vertical ? (isFocused ? 15 : (isRunning ? 5 : 0)) : (isRunning ? 4 : 0);
        const targetOpacity = isFocused ? 255 : (isRunning ? 200 : 0);

        const marginCss = vertical ? 'margin: 0 2px;' : 'margin-bottom: 1px;';
        entry.indicator.set_style(
            `background-color: ${pal.accent}; ${marginCss}`
        );

        entry.indicator.remove_all_transitions();
        if (animate && animationsEnabled()) {
            entry.indicator.ease({
                width: targetW,
                height: targetH,
                opacity: targetOpacity,
                duration: 190,
                mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
            });
        } else {
            entry.indicator.set_size(targetW, targetH);
            entry.indicator.opacity = targetOpacity;
        }

        if (entry.badge) {
            const ring = hexToRgbaCss(pal.surface, 0.92);
            entry.badge.set_style(
                `background-color: ${pal.secondary || pal.accent}; ` +
                `border: 1.5px solid ${ring}; margin: 4px 4px 0 0;`
            );
        }
    }

    applyPalette(pal) {
        this._palette = pal;
        if (!pal || this._destroyed)
            return;
        this._mainGlass?.applyPalette(pal);
        const rim = hexToRgbaCss(pal.accent, pal.light ? 0.48 : 0.52);
        const curMain = this._mainSurface.get_style() || '';
        this._mainSurface.set_style(`${curMain} border: 1.5px solid ${rim};`);

        this._styleLauncher();
        this._styleMediaWidget(this._embeddedMedia);
        this._styleMediaWidget(this._capsuleMedia);
        this._syncAllItemStyles(false);
    }

    _scheduleLayout() {
        if (this._layoutIdleId || this._destroyed)
            return;
        this._layoutIdleId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._layoutIdleId = 0;
            if (!this._destroyed)
                this._updateGeometry();
            return GLib.SOURCE_REMOVE;
        });
    }

    _updateGeometry() {
        const monitor = this._monitor;
        if (this._destroyed || !monitor || !this._chrome || !this._chrome.get_stage() || !this._row?.get_stage())
            return;

        const [, natW] = this._row.get_preferred_width(-1);
        const [, natH] = this._row.get_preferred_height(natW);
        const w = Math.max(1, Math.round(natW));
        const h = Math.max(1, Math.round(natH));
        const pos = this._position;
        const panelH = this._monitorIndex === Main.layoutManager.primaryIndex
            ? Math.round(Main.layoutManager.panelBox?.height || 0)
            : 0;

        let x = 0;
        let y = 0;
        let chromeW = w;
        let chromeH = h;
        if (pos === 'left') {
            x = monitor.x + EDGE_MARGIN;
            y = monitor.y + panelH + Math.round((monitor.height - panelH - h) / 2);
            if (this._visibilityMode === 'always') {
                x = monitor.x;
                chromeW = w + EDGE_MARGIN;
                this._row.set_style(`margin-left: ${EDGE_MARGIN}px;`);
            } else {
                this._row.set_style(null);
            }
            this._edgeTrigger.set_position(monitor.x, monitor.y + panelH);
            this._edgeTrigger.set_size(EDGE_TRIGGER_THICKNESS, Math.max(1, monitor.height - panelH));
        } else if (pos === 'right') {
            x = monitor.x + monitor.width - w - EDGE_MARGIN;
            y = monitor.y + panelH + Math.round((monitor.height - panelH - h) / 2);
            if (this._visibilityMode === 'always') {
                chromeW = w + EDGE_MARGIN;
                this._row.set_style(`margin-right: ${EDGE_MARGIN}px;`);
            } else {
                this._row.set_style(null);
            }
            this._edgeTrigger.set_position(monitor.x + monitor.width - EDGE_TRIGGER_THICKNESS, monitor.y + panelH);
            this._edgeTrigger.set_size(EDGE_TRIGGER_THICKNESS, Math.max(1, monitor.height - panelH));
        } else {
            x = monitor.x + Math.round((monitor.width - w) / 2);
            y = monitor.y + monitor.height - h - EDGE_MARGIN;
            if (this._visibilityMode === 'always') {
                chromeH = h + EDGE_MARGIN;
                this._row.set_style(`margin-bottom: ${EDGE_MARGIN}px;`);
            } else {
                this._row.set_style(null);
            }
            this._edgeTrigger.set_position(monitor.x, monitor.y + monitor.height - EDGE_TRIGGER_THICKNESS);
            this._edgeTrigger.set_size(monitor.width, EDGE_TRIGGER_THICKNESS);
        }

        const prevH = this._restingRect.height;
        this._restingRect = {x, y, width: w, height: h};
        this._chrome.set_position(x, y);
        this._chrome.set_size(chromeW, chromeH);

        this._mainGlass?.syncGeometry();
        if (this._mediaHost.visible)
            this._mediaGlass?.syncGeometry();

        if (prevH !== h)
            this._onGeometryChanged?.();

        this.syncVisibility();
    }

    _windowOverlapsDock() {
        const monitor = this._monitor;
        if (!monitor || !(this._restingRect.width > 0))
            return false;
        const workspace = global.workspace_manager.get_active_workspace();
        const pad = 4;
        const testRect = {
            x: this._restingRect.x - pad,
            y: this._restingRect.y - pad,
            width: this._restingRect.width + pad * 2,
            height: this._restingRect.height + pad * 2,
        };
        return global.display.list_all_windows().some(win => {
            if (!coversDesktop(win, workspace))
                return false;
            return rectsOverlap(win.get_frame_rect(), testRect);
        });
    }

    _cancelHideTimer() {
        if (this._hideTimerId) {
            GLib.Source.remove(this._hideTimerId);
            this._hideTimerId = 0;
        }
    }

    _scheduleHideCheck() {
        this._cancelHideTimer();
        if (this._visibilityMode !== 'intellihide')
            return;
        this._hideTimerId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, HIDE_GRACE_MS, () => {
            this._hideTimerId = 0;
            if (!this._destroyed)
                this.syncVisibility();
            return GLib.SOURCE_REMOVE;
        });
    }

    syncVisibility(animate = true) {
        if (this._destroyed || !this._chrome)
            return;

        const mode = this._visibilityMode;
        const inOverview = Main.overview.visible;
        const keepOpen = this._dockHovered || this._menuOpen || Boolean(this._preview?.isHovered);

        let wantVisible = true;
        if (mode === 'overview') {
            wantVisible = inOverview;
        } else if (mode === 'intellihide') {
            if (inOverview || keepOpen)
                wantVisible = true;
            else
                wantVisible = !this._windowOverlapsDock();
        } else {
            wantVisible = true;
        }

        if (this._edgeTrigger)
            this._edgeTrigger.visible = mode === 'intellihide' && !wantVisible && !inOverview;

        this._setRevealed(wantVisible, animate);
    }

    _setRevealed(show, animate) {
        if (this._revealed === show && this._chrome.visible === show)
            return;
        this._revealed = show;

        const pos = this._position;
        const dist = (this._isVertical ? (this._restingRect.width || 64) : (this._restingRect.height || 64)) + EDGE_MARGIN + 10;
        const hiddenTx = pos === 'left' ? -dist : (pos === 'right' ? dist : 0);
        const hiddenTy = pos === 'bottom' ? dist : 0;

        this._row.remove_all_transitions();

        if (show) {
            this._chrome.visible = true;
            this._row.reactive = true;
            this._mainGlass?.setActive(true);
            if (this._mediaHost.visible)
                this._mediaGlass?.setActive(true);

            if (animate && animationsEnabled()) {
                this._row.ease({
                    opacity: 255,
                    translation_x: 0,
                    translation_y: 0,
                    duration: SLIDE_MS,
                    mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
                    onComplete: () => {
                        this._mainGlass?.syncGeometry();
                        if (this._mediaHost.visible)
                            this._mediaGlass?.syncGeometry();
                    },
                });
            } else {
                this._row.opacity = 255;
                this._row.translation_x = 0;
                this._row.translation_y = 0;
                this._mainGlass?.syncGeometry();
                if (this._mediaHost.visible)
                    this._mediaGlass?.syncGeometry();
            }
        } else {
            this._preview?.hideNow();
            this._row.reactive = false;
            if (animate && animationsEnabled()) {
                this._row.ease({
                    opacity: 0,
                    translation_x: hiddenTx,
                    translation_y: hiddenTy,
                    duration: SLIDE_MS,
                    mode: Clutter.AnimationMode.EASE_IN_QUAD,
                    onComplete: () => {
                        if (!this._revealed && !this._destroyed) {
                            this._chrome.visible = false;
                            this._mainGlass?.setActive(false);
                            this._mediaGlass?.setActive(false);
                        }
                    },
                });
            } else {
                this._row.opacity = 0;
                this._row.translation_x = hiddenTx;
                this._row.translation_y = hiddenTy;
                this._chrome.visible = false;
                this._mainGlass?.setActive(false);
                this._mediaGlass?.setActive(false);
            }
        }
    }

    destroy() {
        if (this._destroyed)
            return;
        this._destroyed = true;
        this._cancelHideTimer();
        if (this._layoutIdleId) {
            GLib.Source.remove(this._layoutIdleId);
            this._layoutIdleId = 0;
        }
        this._closeAppMenu();
        if (this._row) {
            if (this._rowHoverId) {
                this._row.disconnect(this._rowHoverId);
                this._rowHoverId = 0;
            }
            if (this._rowAllocId) {
                this._row.disconnect(this._rowAllocId);
                this._rowAllocId = 0;
            }
        }
        this._mainGlass?.destroy();
        this._mainGlass = null;
        this._mediaGlass?.destroy();
        this._mediaGlass = null;

        if (this._edgeTrigger) {
            Main.layoutManager.removeChrome(this._edgeTrigger);
            this._edgeTrigger.destroy();
            this._edgeTrigger = null;
        }
        if (this._chrome) {
            Main.layoutManager.removeChrome(this._chrome);
            this._chrome.destroy();
            this._chrome = null;
        }
        this._itemEntries = [];
    }
}
