import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Mtk from 'gi://Mtk';
import Shell from 'gi://Shell';
import St from 'gi://St';

import {AppMenu} from 'resource:///org/gnome/shell/ui/appMenu.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

import {GlassSurface} from '../../bento/glassSurface.js';
import {bindTactileButton} from '../../bento/tactile.js';
import {hexToRgbaCss} from '../../palette.js';
import {coversDesktop} from '../carousel/live/monitors.js';
import {computeIconSize, groupGap, readDockMetrics, slotSize} from './layout.js';
import {createMediaWidget, fillMediaWidget, styleMediaWidget} from './mediaWidget.js';

const EDGE_TRIGGER_THICKNESS = 6;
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
        this._revealHoldUntil = 0;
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

    get _metrics() {
        return readDockMetrics(this._settings);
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
                this._revealHoldUntil = 0;
                this._cancelHideTimer();
                this.syncVisibility();
            } else {
                this._clearChildHover();
                this._scheduleHideCheck();
            }
        });
        this._rowLeaveId = this._row.connect('leave-event', (_actor, event) => {
            if (this._destroyed)
                return Clutter.EVENT_PROPAGATE;
            // Clutter bubbles leave-event from child buttons; ignore internal transitions.
            const related = event?.get_related?.();
            if ((related && this._row.contains(related)) || this._row.hover || this._isPointerInDock())
                return Clutter.EVENT_PROPAGATE;
            this._dockHovered = false;
            this._clearChildHover();
            this._scheduleHideCheck();
            return Clutter.EVENT_PROPAGATE;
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
        this._mainSurface.connect('notify::style', () => this._syncSurfaceStyle());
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
            trackFullscreen: false,
        });

        // Thin invisible edge-trigger strip for intellihide reveal (above top windows)
        this._edgeTrigger = new St.Widget({
            reactive: true,
            track_hover: true,
            visible: false,
        });
        const onEdgeActivity = () => {
            if (this._destroyed || this._visibilityMode !== 'intellihide')
                return Clutter.EVENT_PROPAGATE;
            if (!this._revealed && !this._monitor?.inFullscreen) {
                this._revealHoldUntil = GLib.get_monotonic_time() + 650_000;
                this._cancelHideTimer();
                this._edgeTrigger.visible = false;
                this._setRevealed(true, true);
                this._scheduleHideCheck(700);
            }
            return Clutter.EVENT_PROPAGATE;
        };
        this._edgeTrigger.connect('enter-event', onEdgeActivity);
        this._edgeTrigger.connect('motion-event', onEdgeActivity);
        Main.layoutManager.addTopChrome(this._edgeTrigger, {
            affectsStruts: false,
            trackFullscreen: false,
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
            this._launcherFocused = false;
            this._styleLauncher();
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
        btn.connect('leave-event', (_actor, event) => {
            const related = event?.get_related?.();
            if (related && btn.contains(related))
                return Clutter.EVENT_PROPAGATE;
            this._launcherFocused = false;
            this._styleLauncher();
            this._preview?.scheduleHide();
            return Clutter.EVENT_PROPAGATE;
        });
        btn.connect('notify::hover', () => {
            this._styleLauncher();
            if (btn.hover)
                this._showLauncherTooltip(btn);
            else
                this._preview?.scheduleHide();
        });
        btn.connect('key-focus-in', () => {
            this._launcherFocused = true;
            this._styleLauncher();
            this._showLauncherTooltip(btn);
        });
        btn.connect('key-focus-out', () => {
            this._launcherFocused = false;
            this._styleLauncher();
            this._preview?.scheduleHide();
        });

        return btn;
    }

    _showLauncherTooltip(anchor) {
        this._preview?.scheduleShow({
            anchor,
            position: this._position,
            monitor: this._monitor,
            title: 'Aplicativos',
            subtitle: 'Clique direito para ajustes do Dock',
            app: null,
            windows: [],
            showPreviews: false,
        });
    }

    _createMediaWidget(embedded) {
        return createMediaWidget({
            embedded,
            vertical: this._isVertical,
            onOpenMedia: () => {
                this._preview?.hideNow();
                this._onOpenMediaTab?.();
            },
            onPlayPause: () => this._mediaPlayer?.playPause(),
            onHover: (anchor, hovering) => this._showMediaTooltip(anchor, hovering),
        });
    }

    _showMediaTooltip(anchor, hovering) {
        const player = this._mediaPlayer;
        if (!hovering || !player?.title) {
            this._preview?.scheduleHide();
            return;
        }
        this._preview?.scheduleShow({
            anchor,
            position: this._position,
            monitor: this._monitor,
            title: player.title,
            subtitle: player.artist || player.identity || '',
            app: null,
            windows: [],
            showPreviews: false,
        });
    }

    _syncLauncherSlot() {
        const pos = this._settings.get_string('launcher-position') || 'end';
        const iconMode = this._settings.get_string('launcher-icon') || 'grid';
        const customPath = this._settings.get_string('launcher-custom-icon') || '';
        const {gicon, symbolic} = resolveLauncherGIcon(iconMode, customPath);

        this._launcherSymbolic = symbolic;
        this._launcherIcon.set_gicon(gicon);

        const baseSize = slotSize(this._effectiveIconSize());
        const vertical = this._isVertical;
        const btnW = vertical ? baseSize + 6 : baseSize;
        const btnH = vertical ? baseSize : baseSize + 6;
        this._launcherBtn.set_size(btnW, btnH);
        this._launcherIcon.set_icon_size(symbolic ? Math.round(baseSize * 0.42) : Math.round(baseSize * 0.62));
        this._launcherIcon.set_style(
            vertical
                ? (this._position === 'left' ? 'padding-left: 6px;' : 'padding-right: 6px;')
                : 'padding-bottom: 6px;'
        );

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
        const active = this._launcherBtn.hover || Boolean(this._launcherFocused);
        const bg = hexToRgbaCss(pal.accent, pal.light ? 0.20 : 0.18);
        this._launcherBtn.set_style(active ? 'background-color: ' + bg + ';' : null);
        this._launcherIcon.set_style(this._launcherSymbolic ? 'color: ' + pal.accent + ';' : null);
    }

    /** One continuous surface: padding, group gap and rim follow the metrics. */
    _syncSurfaceStyle() {
        if (this._destroyed || !this._mainSurface)
            return;
        const metrics = this._metrics;
        // GlassSurface can refresh its style independently on contrast/theme changes.
        const current = this._mainSurface.get_style() || '';
        const surface = current.replace(/(?:padding|spacing):[^;]*;/g, '').trim();
        const style = `${surface} padding: ${metrics.padding}px; spacing: ${groupGap(metrics)}px;`.trim();
        if (current !== style)
            this._mainSurface.set_style(style);
        this._appsBox?.set_style('spacing: ' + metrics.spacing + 'px;');
    }

    _effectiveIconSize() {
        const hasMedia = Boolean(this._mediaPlayer?.title);
        return computeIconSize({
            metrics: this._metrics,
            count: this._appsData.length,
            vertical: this._isVertical,
            monitor: this._monitor,
            mediaMode: hasMedia ? this._mediaMode : 'off',
            launcherVisible: (this._settings.get_string('launcher-position') || 'end') !== 'hidden',
        });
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
            fillMediaWidget(this._embeddedMedia, player, this._palette);
        if (showCapsule)
            fillMediaWidget(this._capsuleMedia, player, this._palette);
    }

    _rebuildAppItems() {
        this._appsBox.destroy_all_children();
        this._itemEntries = [];
        this._hoveredIndex = -1;

        const iconSize = this._effectiveIconSize();
        const baseSlot = slotSize(iconSize);
        const vertical = this._isVertical;
        // Reserve 6px on the indicator edge so the running pill never touches/overlaps the app icon
        const slotW = vertical ? baseSlot + 6 : baseSlot;
        const slotH = vertical ? baseSlot : baseSlot + 6;
        this._syncSurfaceStyle();
        const showBadges = this._settings.get_boolean('show-badges');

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
                    ? (this._position === 'left' ? 'padding-left: 7px;' : 'padding-right: 7px;')
                    : 'padding-bottom: 7px;',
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
                indicator.set_style(this._position === 'left' ? 'margin-left: 1px;' : 'margin-right: 1px;');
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
            btn.connect('leave-event', (_actor, event) => {
                const related = event?.get_related?.();
                if (related && btn.contains(related))
                    return Clutter.EVENT_PROPAGATE;
                entry.focused = false;
                if (this._hoveredIndex === entry.idx) {
                    this._hoveredIndex = -1;
                    this._applyHoverPhysics();
                }
                this._preview?.scheduleHide();
                this._styleItem(entry, false);
                return Clutter.EVENT_PROPAGATE;
            });

            btn.connect('key-focus-in', () => {
                entry.focused = true;
                this._styleItem(entry, true);
                this._showAppHover(entry);
            });
            btn.connect('key-focus-out', () => {
                entry.focused = false;
                this._styleItem(entry, true);
                this._preview?.scheduleHide();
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
                entry.focused = false;
                this._hoveredIndex = -1;
                this._applyHoverPhysics();
                this._styleItem(entry, false);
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
            // Leave CSS background transitions running when neighboring icons move.
            // Cancelling them freezes a departing icon at an intermediate hover tint.
            for (const property of ['scale-x', 'scale-y', 'translation-x', 'translation-y'])
                entry.btn.remove_transition(property);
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
        const hovered = entry.btn.hover || Boolean(entry.focused);

        let bg = 'transparent';
        if (hovered)
            bg = hexToRgbaCss(pal.accent, isFocused ? 0.24 : 0.16);
        else if (isFocused)
            bg = hexToRgbaCss(pal.accent, 0.13);
        entry.btn.set_style(`background-color: ${bg};`);

        // Morphing OKLCH indicator dot (5px) <-> focused pill (15px)
        const vertical = this._isVertical;
        const targetW = vertical ? (isRunning ? 3 : 0) : (isFocused ? 15 : (isRunning ? 5 : 0));
        const targetH = vertical ? (isFocused ? 15 : (isRunning ? 5 : 0)) : (isRunning ? 3 : 0);
        const targetOpacity = isFocused ? 255 : (isRunning ? 200 : 0);

        const marginCss = vertical
            ? (this._position === 'left' ? 'margin-left: 1px;' : 'margin-right: 1px;')
            : 'margin-bottom: 1px;';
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
        this._mediaGlass?.applyPalette(pal);
        this._syncSurfaceStyle();

        this._styleLauncher();
        styleMediaWidget(this._embeddedMedia, pal);
        styleMediaWidget(this._capsuleMedia, pal);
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

        this._syncSurfaceStyle();

        const [, natW] = this._row.get_preferred_width(-1);
        const [, natH] = this._row.get_preferred_height(natW);
        const w = Math.max(1, Math.round(natW));
        const h = Math.max(1, Math.round(natH));
        const {edgeMargin} = this._metrics;
        const pos = this._position;
        const always = this._visibilityMode === 'always';
        this._row.x_align = always && pos === 'left' ? Clutter.ActorAlign.END
            : always && pos === 'right' ? Clutter.ActorAlign.START : Clutter.ActorAlign.CENTER;
        this._row.y_align = always && pos === 'bottom' ? Clutter.ActorAlign.START : Clutter.ActorAlign.CENTER;
        const panelH = this._monitorIndex === Main.layoutManager.primaryIndex
            ? Math.round(Main.layoutManager.panelBox?.height || 0)
            : 0;

        let x = 0;
        let y = 0;
        let chromeW = w;
        let chromeH = h;
        if (pos === 'left') {
            x = monitor.x + edgeMargin;
            y = monitor.y + panelH + Math.round((monitor.height - panelH - h) / 2);
            if (this._visibilityMode === 'always') {
                x = monitor.x;
                chromeW = w + edgeMargin;

            }
            this._edgeTrigger.set_position(monitor.x, monitor.y + panelH);
            this._edgeTrigger.set_size(EDGE_TRIGGER_THICKNESS, Math.max(1, monitor.height - panelH));
        } else if (pos === 'right') {
            x = monitor.x + monitor.width - w - edgeMargin;
            y = monitor.y + panelH + Math.round((monitor.height - panelH - h) / 2);
            if (this._visibilityMode === 'always') {
                chromeW = w + edgeMargin;

            }
            this._edgeTrigger.set_position(monitor.x + monitor.width - EDGE_TRIGGER_THICKNESS, monitor.y + panelH);
            this._edgeTrigger.set_size(EDGE_TRIGGER_THICKNESS, Math.max(1, monitor.height - panelH));
        } else {
            x = monitor.x + Math.round((monitor.width - w) / 2);
            y = monitor.y + monitor.height - h - edgeMargin;
            if (this._visibilityMode === 'always') {
                chromeH = h + edgeMargin;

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

        this.syncIconGeometries();
        this.syncVisibility();
    }

    getIconRectForApp(appId) {
        if (this._destroyed || !appId || !this._restingRect || !(this._restingRect.width > 0))
            return null;
        const entry = this._itemEntries.find(e => e.id === appId);
        const targetActor = entry?.btn || this._mainSurface;
        if (!targetActor || !this._row)
            return null;
        try {
            // Compute target rect relative to _restingRect so it stays exact even while dock is hidden.
            const [ax, ay] = targetActor.get_transformed_position();
            const [aw, ah] = targetActor.get_transformed_size();
            const [rx, ry] = this._row.get_transformed_position();
            const offX = Number.isFinite(ax - rx) ? (ax - rx) : 0;
            const offY = Number.isFinite(ay - ry) ? (ay - ry) : 0;
            const w = Math.max(24, Math.round(aw || this._iconSize || 42));
            const h = Math.max(24, Math.round(ah || this._iconSize || 42));
            return {
                x: Math.round(this._restingRect.x + offX),
                y: Math.round(this._restingRect.y + offY),
                width: w,
                height: h,
            };
        } catch {
            return {
                x: Math.round(this._restingRect.x + this._restingRect.width / 2 - 20),
                y: Math.round(this._restingRect.y + this._restingRect.height / 2 - 20),
                width: 40,
                height: 40,
            };
        }
    }

    syncIconGeometries() {
        if (this._destroyed || !this._restingRect || !(this._restingRect.width > 0))
            return;
        for (const entry of this._itemEntries) {
            if (!entry.windows || entry.windows.length === 0)
                continue;
            const r = this.getIconRectForApp(entry.id);
            if (!r)
                continue;
            const rect = new Mtk.Rectangle({x: r.x, y: r.y, width: r.width, height: r.height});
            for (const win of entry.windows) {
                if (win.get_monitor() !== this._monitorIndex && Main.layoutManager.monitors.length > 1)
                    continue;
                try {
                    win.set_icon_geometry(rect);
                } catch {
                    /* Window may have closed. */
                }
            }
        }
    }

    pulseAppIcon(appId) {
        if (this._destroyed || !appId || !animationsEnabled() || !this._revealed)
            return;
        const entry = this._itemEntries.find(e => e.id === appId);
        const iconWrap = entry?.iconWrap;
        if (!iconWrap)
            return;
        iconWrap.set_pivot_point(0.5, 0.5);
        iconWrap.remove_transition('scale-x');
        iconWrap.remove_transition('scale-y');
        iconWrap.ease({
            scale_x: 1.18,
            scale_y: 1.18,
            duration: 105,
            mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
            onComplete: () => {
                if (this._destroyed || !iconWrap.get_stage())
                    return;
                iconWrap.ease({
                    scale_x: 1.0,
                    scale_y: 1.0,
                    duration: 145,
                    mode: Clutter.AnimationMode.EASE_OUT_BACK,
                });
            },
        });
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

    _isPointerInDock(pad = 6) {
        if (!this._restingRect || !(this._restingRect.width > 0) || !(this._restingRect.height > 0))
            return false;
        try {
            const [px, py] = global.get_pointer();
            const r = this._restingRect;
            return px >= r.x - pad && px <= r.x + r.width + pad &&
                py >= r.y - pad && py <= r.y + r.height + pad;
        } catch {
            return false;
        }
    }

    _cancelHideTimer() {
        if (this._hideTimerId) {
            GLib.Source.remove(this._hideTimerId);
            this._hideTimerId = 0;
        }
    }

    _scheduleHideCheck(delayMs = HIDE_GRACE_MS) {
        this._cancelHideTimer();
        if (this._visibilityMode !== 'intellihide')
            return;
        this._hideTimerId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, delayMs, () => {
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
        const inOverview = Boolean(Main.overview.visibleTarget ?? Main.overview.visible);
        const inFullscreen = !inOverview && Boolean(this._monitor?.inFullscreen);
        const holdActive = this._revealHoldUntil > GLib.get_monotonic_time();
        const physicallyOver = this._isPointerInDock(8);
        if (!physicallyOver && this._dockHovered)
            this._dockHovered = false;
        const pointerOver = physicallyOver && Boolean(
            this._dockHovered ||
            (this._row?.mapped && this._row?.hover) ||
            (this._revealed && this._chrome.visible)
        );
        const keepOpen = pointerOver || this._menuOpen || Boolean(this._preview?.isHovered) || holdActive;

        let wantVisible = true;
        if (inFullscreen) {
            wantVisible = false;
        } else if (mode === 'overview') {
            wantVisible = inOverview;
        } else if (mode === 'intellihide') {
            if (inOverview || keepOpen)
                wantVisible = true;
            else
                wantVisible = !this._windowOverlapsDock();
        } else {
            wantVisible = true;
        }

        if (wantVisible && (!holdActive || inOverview || pointerOver))
            this._cancelHideTimer();

        if (this._edgeTrigger) {
            const wantEdge = mode === 'intellihide' && !wantVisible && !inOverview && !inFullscreen;
            this._edgeTrigger.visible = wantEdge;
            if (wantEdge) {
                try {
                    Main.uiGroup.set_child_above_sibling(this._edgeTrigger, null);
                } catch {
                    /* Best-effort z-order raise. */
                }
            }
        }

        this._setRevealed(wantVisible, animate);
    }

    _clearChildHover() {
        this._hoveredIndex = -1;
        this._launcherFocused = false;
        for (const entry of this._itemEntries)
            entry.focused = false;
        this._applyHoverPhysics();
        this._styleLauncher();
        this._syncAllItemStyles(false);
    }

    resetHoverState() {
        if (this._destroyed)
            return;
        this._dockHovered = false;
        this._revealHoldUntil = 0;
        this._preview?.hideNow();
        this._clearChildHover();
    }

    setGlassSuppressed(suppressed) {
        if (this._destroyed)
            return;
        this._mainGlass?.setSuppressed(suppressed);
        if (this._mediaHost?.visible)
            this._mediaGlass?.setSuppressed(suppressed);
        if (!suppressed) {
            this._syncSurfaceStyle();
            this._mainGlass?.syncGeometry();
            if (this._mediaHost?.visible)
                this._mediaGlass?.syncGeometry();
        }
    }

    _setRevealed(show, animate) {
        const atRestShown = show && this._revealed && this._chrome.visible &&
            this._row.opacity === 255 &&
            Math.abs(this._row.translation_x) < 0.5 &&
            Math.abs(this._row.translation_y) < 0.5 &&
            !this._row.get_transition('opacity');
        const atRestHidden = !show && !this._revealed && !this._chrome.visible;
        if (atRestShown || atRestHidden)
            return;
        this._revealed = show;

        const {edgeMargin} = this._metrics;
        const pos = this._position;
        const dist = (this._isVertical ? (this._restingRect.width || 64) : (this._restingRect.height || 64)) + edgeMargin + 10;
        const hiddenTx = pos === 'left' ? -dist : (pos === 'right' ? dist : 0);
        const hiddenTy = pos === 'bottom' ? dist : 0;

        this._row.remove_all_transitions();

        if (show) {
            if (this._edgeTrigger)
                this._edgeTrigger.visible = false;
            this._chrome.visible = true;
            this._row.reactive = true;
            this._mainGlass?.setActive(true);
            if (this._mediaHost.visible)
                this._mediaGlass?.setActive(true);

            // If sliding in from hidden, ensure starting transform is off-screen so ease is smooth.
            if (animate && animationsEnabled() && this._row.opacity < 250) {
                if (this._row.opacity === 0 && this._row.translation_x === 0 && this._row.translation_y === 0) {
                    this._row.translation_x = hiddenTx;
                    this._row.translation_y = hiddenTy;
                }
                this.setGlassSuppressed(true);
                this._row.ease({
                    opacity: 255,
                    translation_x: 0,
                    translation_y: 0,
                    duration: SLIDE_MS,
                    mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
                    onComplete: () => {
                        if (this._destroyed)
                            return;
                        if (!Main.layoutManager._startingUp)
                            this.setGlassSuppressed(false);
                    },
                });
            } else {
                this._row.opacity = 255;
                this._row.translation_x = 0;
                this._row.translation_y = 0;
                if (!Main.layoutManager._startingUp)
                    this.setGlassSuppressed(false);
            }
        } else {
            this._revealHoldUntil = 0;
            this.resetHoverState();
            this._row.reactive = false;
            if (animate && animationsEnabled()) {
                this.setGlassSuppressed(true);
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
            if (this._rowLeaveId) {
                this._row.disconnect(this._rowLeaveId);
                this._rowLeaveId = 0;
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
