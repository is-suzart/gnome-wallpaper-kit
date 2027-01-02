import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';

import * as AppFavorites from 'resource:///org/gnome/shell/ui/appFavorites.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {RoundedClipEffect} from '../../bento/roundedClip.js';
import {PaletteWatcher} from '../../palette.js';
import {WindowChanges} from '../carousel/live/monitors.js';
import {MprisManager} from '../island/mpris.js';
import {DockBar} from './dockBar.js';
import {readInt} from './layout.js';
import {DockMinimizeController} from './minimizeEffect.js';
import {WindowPreviewPopover} from './windowPreview.js';

const DOCK_WINDOW_TYPES = new Set([
    Meta.WindowType.NORMAL,
    Meta.WindowType.DIALOG,
    Meta.WindowType.MODAL_DIALOG,
]);

function isDockWindow(win, app = null) {
    if (!win)
        return false;
    // Call method is_skip_taskbar() so JS overrides (e.g. Wallpaper Engine renderer) are respected.
    if (win.is_skip_taskbar?.() || win.skip_taskbar)
        return false;
    if (win.is_override_redirect?.())
        return false;
    if (!DOCK_WINDOW_TYPES.has(win.get_window_type()))
        return false;
    // Ignore invisible 0x0 untitled helper windows from window-backed apps ("Desconhecido").
    if (app?.is_window_backed?.() && !win.minimized) {
        const title = (win.get_title() || '').trim();
        const comp = win.get_compositor_private?.();
        const w = comp?.width ?? 0;
        const h = comp?.height ?? 0;
        if (!title && (!comp || w <= 1 || h <= 1))
            return false;
    }
    return true;
}

const STRUCTURAL_KEYS = new Set([
    'visibility-mode',
    'position',
    'monitors',
]);

const VISUAL_KEYS = new Set([
    'icon-size',
    'hover-style',
    'window-previews',
    'media-mode',
    'launcher-position',
    'launcher-icon',
    'launcher-custom-icon',
    'show-badges',
    'dock-padding',
    'item-spacing',
    'edge-margin',
]);

export class DockModule {
    constructor(ctx) {
        this._ctx = ctx;
        this._bars = [];
        this._signals = [];
        this._sourceSignals = new Map();
        this._runningOrder = new Map();
        this._runningSeq = 0;
        this._syncIdleId = 0;
        this._origDashHeight = null;
        this._origDashVisible = true;
        this._origDashOpacity = 255;
        this._hiddenDashChildren = [];
        this._dashHidden = false;
        this._origAppDisplayStyle = undefined;
        this._appDisplayStyled = false;
        this._origThumbIndicatorStyle = undefined;
        this._thumbIndicatorStyled = false;
        this._clippedThumbs = new Set();
        this._thumbBoxChildAddedId = 0;
        this._clippedWorkspaces = new Set();
        this._stateAdjId = 0;
    }

    enable() {
        this._settings = this._ctx.getSettings('org.gnome.shell.extensions.bocchi-dock');
        this._appSystem = Shell.AppSystem.get_default();
        this._windowTracker = Shell.WindowTracker.get_default();
        this._favorites = AppFavorites.getAppFavorites();

        this._paletteWatcher = new PaletteWatcher(pal => this._applyPalette(pal), 'Bocchi Dock');
        this._palette = this._paletteWatcher.palette;

        this._preview = new WindowPreviewPopover({
            palette: this._palette,
            onVisibilityChanged: () => this._syncAllVisibility(),
        });

        this._mpris = new MprisManager(() => {
            const player = this._mpris?.activePlayer ?? null;
            for (const bar of this._bars)
                bar.updateMedia(player);
        });

        this._windowChanges = new WindowChanges(() => {
            this._scheduleAppsSync();
            this._syncAllVisibility();
        });

        this._hideStockDash();
        this._setupThumbnailsStyling();
        this._bindSignals();
        this._rebuildBars();

        this._minimizeCtrl = new DockMinimizeController({
            getSettings: () => this._settings,
            getTargetForWindow: win => this._getMinimizeTarget(win),
            onPulseApp: appId => {
                for (const bar of this._bars)
                    bar.pulseAppIcon(appId);
            },
        });
    }

    _getMinimizeTarget(win) {
        if (!win || this._bars.length === 0)
            return null;
        const monIdx = win.get_monitor();
        const bar = this._bars.find(b => b._monitorIndex === monIdx) ?? this._bars[0];
        if (!bar)
            return null;
        const app = this._windowTracker?.get_window_app(win);
        const appId = app?.get_id?.() ?? null;
        const rect = appId ? bar.getIconRectForApp(appId) : null;
        if (!rect)
            return null;
        return {
            rect,
            position: this._settings?.get_string('position') || 'bottom',
            appId,
        };
    }

    _hideStockDash() {
        const dash = Main.overview?.dash;
        if (!dash || this._dashHidden)
            return;
        this._origDashVisible = dash.visible;
        this._origDashHeight = dash.height;
        this._origDashOpacity = dash.opacity;
        this._hiddenDashChildren = [];
        for (const child of dash.get_children()) {
            if (child.visible) {
                child.hide();
                this._hiddenDashChildren.push(child);
            }
        }
        dash.opacity = 0;
        this._dashHidden = true;
        this._syncOverviewSpacer();
    }

    _syncOverviewSpacer() {
        const dash = Main.overview?.dash;
        const controls = Main.overview?._overview?.controls;
        const appDisplay = controls?._appDisplay;
        const pos = this._settings?.get_string('position') || 'bottom';
        const primaryBar = this._bars.find(b => b._monitorIndex === Main.layoutManager.primaryIndex) ?? this._bars[0];

        if (dash && this._dashHidden) {
            if (pos === 'bottom') {
                const barH = primaryBar?._restingRect?.height || ((this._settings?.get_int('icon-size') || 42) + 24);
                // Reserve dock height + bottom margin + breathing room above dock in Overview
                const reserveH = Math.max(72, Math.round(barH + 22));
                dash.show();
                dash.height = reserveH;
                dash.opacity = 0;
            } else {
                dash.hide();
                dash.height = 0;
            }
        }

        if (appDisplay) {
            if (pos === 'left' || pos === 'right') {
                if (!this._appDisplayStyled) {
                    this._origAppDisplayStyle = appDisplay.style;
                    this._appDisplayStyled = true;
                }
                const barW = primaryBar?._restingRect?.width || ((this._settings?.get_int('icon-size') || 42) + 24);
                const edgeMargin = readInt(this._settings, 'edge-margin');
                // Symmetric horizontal reserve keeps the App Grid centered while clearing `<` and `>` arrows
                const reserveW = Math.max(76, Math.round(barW + edgeMargin + 16));
                const base = this._origAppDisplayStyle ? `${this._origAppDisplayStyle}; ` : '';
                appDisplay.set_style(`${base}padding-left: ${reserveW}px; padding-right: ${reserveW}px;`);
            } else if (this._appDisplayStyled) {
                appDisplay.set_style(this._origAppDisplayStyle ?? null);
                this._appDisplayStyled = false;
            }
        }
    }

    _setupThumbnailsStyling() {
        const tb = Main.overview?._overview?.controls?._thumbnailsBox;
        if (!tb)
            return;
        if (!this._thumbBoxChildAddedId) {
            this._thumbBoxChildAddedId = tb.connect('child-added', (_box, child) => {
                this._clipThumbnail(child);
            });
        }
        const stateAdj = Main.overview?._overview?.controls?._stateAdjustment;
        if (stateAdj && !this._stateAdjId) {
            this._stateAdjId = stateAdj.connect('notify::value', () => {
                this._syncWorkspaceAppGridRounding();
            });
        }
        this._syncThumbnailsStyling();
        this._syncWorkspaceAppGridRounding();
    }

    _syncWorkspaceAppGridRounding() {
        const controls = Main.overview?._overview?.controls;
        const stateVal = controls?._stateAdjustment?.value ?? 0;
        const wd = controls?._workspacesDisplay;
        // GNOME drops WorkspaceBackground.rounded_clip_radius to 0 in APP_GRID (state > 1);
        // apply our anti-aliased RoundedClipEffect(12) to each Workspace preview while in APP_GRID.
        if (stateVal > 1.05 && wd) {
            const radius = Math.round(Math.min(12, Math.max(0, (stateVal - 1.0) * 12)));
            for (const view of wd._workspacesViews ?? []) {
                for (const ws of view._workspaces ?? []) {
                    if (!ws)
                        continue;
                    let eff = ws.get_effect('bocchi-ws-appgrid-clip');
                    if (!eff) {
                        eff = new RoundedClipEffect(radius);
                        ws.add_effect_with_name('bocchi-ws-appgrid-clip', eff);
                        this._clippedWorkspaces.add(ws);
                        ws.connect('destroy', () => this._clippedWorkspaces.delete(ws));
                    } else {
                        eff.radius = radius;
                    }
                }
            }
        } else if (this._clippedWorkspaces.size > 0) {
            for (const ws of [...this._clippedWorkspaces]) {
                try {
                    ws.remove_effect_by_name('bocchi-ws-appgrid-clip');
                } catch {
                    /* Already disposed. */
                }
            }
            this._clippedWorkspaces.clear();
        }
    }

    _clipThumbnail(actor) {
        if (!actor || this._clippedThumbs.has(actor))
            return;
        // Only clip actual WorkspaceThumbnail widgets (skip the indicator overlay itself)
        if (!actor.has_style_class_name?.('workspace-thumbnail'))
            return;
        try {
            if (!actor.get_effect('bocchi-thumb-clip'))
                actor.add_effect_with_name('bocchi-thumb-clip', new RoundedClipEffect(10));
            this._clippedThumbs.add(actor);
            actor.connect('destroy', () => this._clippedThumbs.delete(actor));
        } catch {
            // Best-effort thumbnail rounding.
        }
    }

    _syncThumbnailsStyling() {
        const tb = Main.overview?._overview?.controls?._thumbnailsBox;
        if (!tb)
            return;
        for (const thumb of tb._thumbnails ?? [])
            this._clipThumbnail(thumb);
        for (const child of tb.get_children?.() ?? [])
            this._clipThumbnail(child);

        const ind = tb._indicator;
        if (ind && this._palette?.accent) {
            if (!this._thumbIndicatorStyled) {
                this._origThumbIndicatorStyle = ind.style;
                this._thumbIndicatorStyled = true;
            }
            ind.set_style(
                `border: 2.5px solid ${this._palette.accent}; border-radius: 13px; padding: 0;`
            );
        }
    }

    _restoreThumbnailsStyling() {
        const tb = Main.overview?._overview?.controls?._thumbnailsBox;
        if (tb && this._thumbBoxChildAddedId) {
            try {
                tb.disconnect(this._thumbBoxChildAddedId);
            } catch {
                /* Already disposed. */
            }
            this._thumbBoxChildAddedId = 0;
        }
        for (const actor of [...this._clippedThumbs]) {
            try {
                actor.remove_effect_by_name('bocchi-thumb-clip');
            } catch {
                /* Already disposed. */
            }
        }
        this._clippedThumbs.clear();

        const stateAdj = Main.overview?._overview?.controls?._stateAdjustment;
        if (stateAdj && this._stateAdjId) {
            try {
                stateAdj.disconnect(this._stateAdjId);
            } catch {
                /* Already disposed. */
            }
            this._stateAdjId = 0;
        }
        for (const ws of [...this._clippedWorkspaces]) {
            try {
                ws.remove_effect_by_name('bocchi-ws-appgrid-clip');
            } catch {
                /* Already disposed. */
            }
        }
        this._clippedWorkspaces.clear();

        if (tb?._indicator && this._thumbIndicatorStyled) {
            try {
                tb._indicator.set_style(this._origThumbIndicatorStyle ?? null);
            } catch {
                /* Already disposed. */
            }
            this._thumbIndicatorStyled = false;
        }
    }

    _restoreStockDash() {
        const appDisplay = Main.overview?._overview?.controls?._appDisplay;
        if (appDisplay && this._appDisplayStyled) {
            try {
                appDisplay.set_style(this._origAppDisplayStyle ?? null);
            } catch {
                /* Already disposed. */
            }
            this._appDisplayStyled = false;
        }
        const dash = Main.overview?.dash;
        if (!dash || !this._dashHidden)
            return;
        for (const child of this._hiddenDashChildren) {
            try {
                child.show();
            } catch {
                /* Already disposed. */
            }
        }
        this._hiddenDashChildren = [];
        dash.opacity = this._origDashOpacity ?? 255;
        dash.height = this._origDashHeight ?? -1;
        if (this._origDashVisible)
            dash.show();
        else
            dash.hide();
        this._dashHidden = false;
    }

    _bindSignals() {
        for (const key of STRUCTURAL_KEYS) {
            this._signals.push([
                this._settings,
                this._settings.connect(`changed::${key}`, () => this._rebuildBars()),
            ]);
        }
        for (const key of VISUAL_KEYS) {
            this._signals.push([
                this._settings,
                this._settings.connect(`changed::${key}`, () => {
                    this._syncAppsNow();
                    const player = this._mpris?.activePlayer ?? null;
                    for (const bar of this._bars) {
                        bar.updateMedia(player);
                        bar.applyPalette(this._palette);
                    }
                }),
            ]);
        }

        this._signals.push(
            [this._appSystem, this._appSystem.connect('app-state-changed', () => this._scheduleAppsSync())],
            [this._favorites, this._favorites.connect('changed', () => this._scheduleAppsSync())],
            [this._windowTracker, this._windowTracker.connect('notify::focus-app', () => this._syncFocus())],
            [Main.layoutManager, Main.layoutManager.connect('monitors-changed', () => this._rebuildBars())],
            [Main.layoutManager, Main.layoutManager.connect('startup-complete', () => {
                for (const bar of this._bars) {
                    bar.resetHoverState();
                    bar.setGlassSuppressed(false);
                    bar._scheduleLayout();
                }
                this._syncAllVisibility(false);
            })],
            [Main.overview, Main.overview.connect('showing', () => {
                this._syncOverviewSpacer();
                this._syncThumbnailsStyling();
                this._syncAllVisibility();
            })],
            [Main.overview, Main.overview.connect('shown', () => {
                this._syncThumbnailsStyling();
                this._syncAllVisibility(false);
            })],
            [Main.overview, Main.overview.connect('hiding', () => this._syncAllVisibility())],
            [Main.overview, Main.overview.connect('hidden', () => {
                for (const bar of this._bars)
                    bar.resetHoverState();
                this._syncAllVisibility();
            })],
            [global.display, global.display.connect('in-fullscreen-changed', () => this._syncAllVisibility())]
        );

        // Watch Main.messageTray for subtle unread notification badges
        const tray = Main.messageTray;
        if (tray) {
            this._signals.push(
                [tray, tray.connect('source-added', (_t, src) => {
                    this._watchTraySource(src);
                    this._scheduleAppsSync();
                })],
                [tray, tray.connect('source-removed', (_t, src) => {
                    this._unwatchTraySource(src);
                    this._scheduleAppsSync();
                })]
            );
            for (const src of tray.getSources())
                this._watchTraySource(src);
        }
    }

    _watchTraySource(source) {
        if (!source || this._sourceSignals.has(source))
            return;
        const ids = [
            source.connect('notification-added', () => this._scheduleAppsSync()),
            source.connect('notify::count', () => this._scheduleAppsSync()),
            source.connect('destroy', () => {
                this._unwatchTraySource(source);
                this._scheduleAppsSync();
            }),
        ];
        this._sourceSignals.set(source, ids);
    }

    _unwatchTraySource(source) {
        const ids = this._sourceSignals.get(source);
        if (!ids)
            return;
        for (const id of ids) {
            try {
                source.disconnect(id);
            } catch {
                /* Already disposed. */
            }
        }
        this._sourceSignals.delete(source);
    }

    _targetMonitorIndices() {
        const mode = this._settings.get_string('monitors') || 'primary';
        const total = Main.layoutManager.monitors.length;
        if (total === 0)
            return [];
        if (mode === 'all')
            return Array.from({length: total}, (_, i) => i);
        return [Main.layoutManager.primaryIndex];
    }

    _destroyBars() {
        for (const bar of this._bars)
            bar.destroy();
        this._bars = [];
    }

    _rebuildBars() {
        this._preview?.hideNow();
        this._destroyBars();

        const indices = this._targetMonitorIndices();
        for (const monitorIndex of indices) {
            const bar = new DockBar({
                monitorIndex,
                settings: this._settings,
                palette: this._palette,
                previewPopover: this._preview,
                onOpenTweaks: () => this._ctx.openTweaks('modules'),
                onOpenMediaTab: () => this._openMediaTab(),
                onAppsChanged: () => this._scheduleAppsSync(),
                onGeometryChanged: () => this._syncOverviewSpacer(),
            });
            this._bars.push(bar);
        }

        this._syncAppsNow();
        const player = this._mpris?.activePlayer ?? null;
        for (const bar of this._bars)
            bar.updateMedia(player);
        this._syncOverviewSpacer();
        this._syncAllVisibility(false);
        if (Main.layoutManager._startingUp) {
            for (const bar of this._bars)
                bar.setGlassSuppressed(true);
        }
    }

    _openMediaTab() {
        const dateMenu = Main.panel.statusArea.dateMenu;
        if (dateMenu?.menu)
            dateMenu.menu.open(true);
    }

    _collectUnreadMap() {
        const counts = new Map();
        const tray = Main.messageTray;
        if (!tray)
            return counts;
        for (const source of tray.getSources()) {
            const n = (source.notifications ?? []).filter(notif => !notif.forFeedback).length;
            if (!n)
                continue;
            const appId = source.app?.get_id?.();
            if (appId) {
                counts.set(appId, (counts.get(appId) ?? 0) + n);
            } else if (source.title) {
                const key = `title:${source.title.toLowerCase()}`;
                counts.set(key, (counts.get(key) ?? 0) + n);
            }
        }
        return counts;
    }

    _collectUnifiedApps() {
        const unreadMap = this._collectUnreadMap();
        const seen = new Set();
        const list = [];

        const pushApp = app => {
            if (!app)
                return;
            const id = app.get_id();
            if (!id || seen.has(id))
                return;
            seen.add(id);
            const windows = app.get_windows().filter(w => isDockWindow(w, app));
            const nameKey = `title:${(app.get_name() || '').toLowerCase()}`;
            const unread = (unreadMap.get(id) ?? 0) + (unreadMap.get(nameKey) ?? 0);
            list.push({app, windows, unread});
        };

        // Unified flow: pinned favorites followed seamlessly by running apps (no divider)
        for (const app of this._favorites.getFavorites())
            pushApp(app);

        // Keep running (unpinned) apps in stable launch order instead of GNOME's MRU focus order.
        const runningUnpinned = [];
        const activeUnpinnedIds = new Set();
        for (const app of this._appSystem.get_running()) {
            const id = app?.get_id?.();
            if (!id || seen.has(id))
                continue;
            const wins = app.get_windows().filter(w => isDockWindow(w, app));
            if (wins.length === 0)
                continue;
            activeUnpinnedIds.add(id);
            runningUnpinned.push({app, id, wins});
        }

        // Release slots of apps that were fully closed (or moved into favorites)
        for (const id of [...this._runningOrder.keys()]) {
            if (!activeUnpinnedIds.has(id))
                this._runningOrder.delete(id);
        }

        // Assign stable slots to newly opened unpinned apps, seeded by earliest window creation sequence
        const fresh = runningUnpinned
            .filter(entry => !this._runningOrder.has(entry.id))
            .map(entry => ({
                id: entry.id,
                seq: Math.min(...entry.wins.map(w => {
                    const s = w.get_stable_sequence?.();
                    return typeof s === 'number' ? s : Number.MAX_SAFE_INTEGER;
                })),
            }))
            .sort((a, b) => a.seq - b.seq);

        for (const item of fresh)
            this._runningOrder.set(item.id, ++this._runningSeq);

        runningUnpinned.sort(
            (a, b) => (this._runningOrder.get(a.id) ?? 0) - (this._runningOrder.get(b.id) ?? 0)
        );

        for (const entry of runningUnpinned)
            pushApp(entry.app);

        return list;
    }

    _scheduleAppsSync() {
        if (this._syncIdleId)
            return;
        this._syncIdleId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._syncIdleId = 0;
            this._syncAppsNow();
            return GLib.SOURCE_REMOVE;
        });
    }

    _syncAppsNow() {
        const apps = this._collectUnifiedApps();
        const activeAppId = this._windowTracker?.focus_app?.get_id?.() ?? null;
        for (const bar of this._bars)
            bar.updateApps(apps, activeAppId);
    }

    _syncFocus() {
        const activeAppId = this._windowTracker?.focus_app?.get_id?.() ?? null;
        for (const bar of this._bars)
            bar.updateFocus(activeAppId);
    }

    _syncAllVisibility(animate = true) {
        for (const bar of this._bars)
            bar.syncVisibility(animate);
    }

    _applyPalette(pal) {
        this._palette = pal;
        this._preview?.applyPalette(pal);
        for (const bar of this._bars)
            bar.applyPalette(pal);
        this._syncThumbnailsStyling();
    }

    disable() {
        if (this._syncIdleId) {
            GLib.Source.remove(this._syncIdleId);
            this._syncIdleId = 0;
        }
        for (const [obj, id] of this._signals) {
            try {
                obj.disconnect(id);
            } catch {
                /* Already disposed. */
            }
        }
        this._signals = [];
        for (const src of [...this._sourceSignals.keys()])
            this._unwatchTraySource(src);
        this._runningOrder.clear();
        this._runningSeq = 0;

        this._destroyBars();
        this._minimizeCtrl?.destroy();
        this._minimizeCtrl = null;
        this._preview?.destroy();
        this._preview = null;
        this._windowChanges?.destroy();
        this._windowChanges = null;
        this._mpris?.destroy();
        this._mpris = null;
        this._paletteWatcher?.destroy();
        this._paletteWatcher = null;
        this._restoreThumbnailsStyling();
        this._restoreStockDash();
        this._settings = null;
    }
}
