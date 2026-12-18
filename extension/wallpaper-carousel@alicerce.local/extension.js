import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import {ExtensionState} from 'resource:///org/gnome/shell/misc/extensionUtils.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import {
    noteTransitionFinished, noteTransitionStarted,
    setWallpaperFadeManager, setWallpaperTransitionHooks,
} from './background.js';
import {Carousel} from './carousel.js';
import {publishGreeter} from './greeter.js';
import {LiveWallpaper} from './live/controller.js';
import {coversDesktop, WindowChanges} from './live/monitors.js';
import {FavoriteRotation, refreshWorkshopStill} from './rotation.js';
import {WallpaperTransitions} from './transitions.js';
import {hasEngine, setEngineService} from './workshop.js';

const LEGACY = 'wayland-wallpaperengine@bhuwanjoshi-01.github.io';
const ATTACHED_PANEL = 'bocchi-island-attached';
const BLUR_MY_SHELL = 'blur-my-shell@aunetx';
const SQUARE_PANEL_STYLE = 'border-radius: 0px !important;';
const LIVE_INTERFACE = '<node><interface name="org.alicerce.WallpaperCarousel">' +
    '<method name="RendererReady"><arg type="b" direction="out"/></method>' +
    '<method name="RotateNow"/>' +
    '<method name="ToggleCarousel"/>' +
    '<method name="RefreshStill"><arg name="id" type="s" direction="in"/></method>' +
    '</interface></node>';

export default class WallpaperCarousel extends Extension {
    enable() {
        this.settings = this.getSettings();
        setWallpaperFadeManager(() => {
            const {primaryIndex, _bgManagers} = Main.layoutManager;
            return _bgManagers?.[primaryIndex];
        });
        this.transitions = new WallpaperTransitions(this.settings, {
            onTransitionStart: (_manager, duration) => noteTransitionStarted(duration),
            onTransitionEnd: () => noteTransitionFinished(),
        });
        setWallpaperTransitionHooks({
            canAnimate: () => this.transitions?.canAnimate() ?? false,
            getDuration: () => this.transitions?.getDuration() ?? 680,
            setSuppressLiveClones: (suppressed, options) =>
                this.live?.setTransitionSuppressed(suppressed, options),
        });
        this.panelWindows = new WindowChanges(() => this._updateIsland());
        this.panelHeightChanged = Main.layoutManager.panelBox.connect('notify::height',
            () => this._updateIsland());
        this.panelStyleChanged = Main.panel.connect('style-changed', () => this._queueIslandCorners());
        this._updateIsland();
        this.rotation = new FavoriteRotation(this.settings, publishGreeter, {
            isWorkshopEnabled: () => this.settings.get_boolean('engine-enabled') && hasEngine(),
            isCarouselOpen: () => !this.carousel?.closed,
            getLive: () => this.live,
        });
        this.carousel = new Carousel(this.settings, () => this.openPreferences(), publishGreeter, {
            getLive: () => this.live,
            onApplied: () => this.rotation?.noteManualApply(),
            onShuffle: () => {
                this.rotation?.rotateNow({reason: 'manual'}).catch(error =>
                    console.warn(`Wallpaper Carousel: ${error.message}`));
            },
        });
        this.changeId = this.settings.connect('changed::show-indicator', () => this._indicator());
        this.engineChanged = this.settings.connect('changed::engine-enabled', () => this._queueLive());
        this.extensionChanged = Main.extensionManager.connect('extension-state-changed', (_manager, extension) => {
            if (extension.uuid === LEGACY) this._queueLive();
            if (extension.uuid === BLUR_MY_SHELL) this._queueIslandCorners();
        });
        this.sessionChanged = Main.sessionMode.connect('updated', () => {
            if (Main.sessionMode.isLocked && !this.carousel.closed) this.carousel.close();
        });
        this.rendererBus = Gio.DBusExportedObject.wrapJSObject(LIVE_INTERFACE, {
            RendererReady: () => !!this.live,
            RotateNow: () => {
                this.rotation?.rotateNow({reason: 'manual'}).catch(error =>
                    console.warn(`Wallpaper Carousel: ${error.message}`));
            },
            ToggleCarousel: () => {
                this.carousel?.toggle().catch(error =>
                    console.warn(`Wallpaper Carousel: ${error.message}`));
            },
            RefreshStillAsync: ([id], invocation) => {
                this.refreshCancel?.cancel();
                const cancel = new Gio.Cancellable();
                this.refreshCancel = cancel;
                refreshWorkshopStill(id, this.settings, cancel, () => this.live, publishGreeter)
                    .then(() => invocation.return_value(null))
                    .catch(error => invocation.return_dbus_error(
                        'org.alicerce.WallpaperCarousel.RefreshFailed', error.message))
                    .finally(() => {
                        if (this.refreshCancel === cancel)
                            this.refreshCancel = null;
                    });
            },
        });
        this.rendererBus.export(Gio.DBus.session, '/org/alicerce/WallpaperCarousel');
        Main.wm.addKeybinding('toggle-carousel', this.settings, Meta.KeyBindingFlags.NONE,
            Shell.ActionMode.NORMAL | Shell.ActionMode.OVERVIEW, () => this.carousel.toggle());
        this._indicator();
        this._queueLive();
        this.rotation.enable();
    }

    _updateIsland() {
        const {primaryMonitor: monitor, panelBox} = Main.layoutManager;
        const bottom = panelBox.y + panelBox.height;
        const workspace = global.workspace_manager.get_active_workspace();
        const attached = monitor && panelBox.height > 0 &&
            global.display.list_all_windows().some(win => {
                if (!coversDesktop(win, workspace))
                    return false;
                const frame = win.get_frame_rect();
                return frame.x < monitor.x + monitor.width && frame.x + frame.width > monitor.x &&
                    frame.y <= bottom + 1 && frame.y + frame.height > bottom;
            });
        if (attached)
            Main.panel.add_style_class_name(ATTACHED_PANEL);
        else
            Main.panel.remove_style_class_name(ATTACHED_PANEL);
        this._queueIslandCorners();
    }

    _queueIslandCorners() {
        if (this.islandCornersIdle)
            return;
        this.islandCornersIdle = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this.islandCornersIdle = 0;
            if (!Main.panel || !Main.panel.get_stage())
                return GLib.SOURCE_REMOVE;
            const [square] = Main.panel.get_theme_node().lookup_length('-bocchi-square-panel', false);
            this._syncIslandCorners(square);
            return GLib.SOURCE_REMOVE;
        });
    }

    _syncIslandCorners(square) {
        const panel = Main.panel;
        if (!panel || !panel.get_stage())
            return;
        const inline = panel.get_style() ?? '';
        if (square && !inline.trimEnd().endsWith(SQUARE_PANEL_STYLE)) {
            // Blur my Shell can also draw a radius through the panel's inline style.
            const otherStyles = inline.replace(SQUARE_PANEL_STYLE, '').trim();
            const prefix = otherStyles ? otherStyles.replace(/;?$/, '; ') : '';
            panel.set_style(prefix + SQUARE_PANEL_STYLE);
            this.ownsSquareStyle = true;
        } else if (!square && this.ownsSquareStyle) {
            panel.set_style(inline.replace(SQUARE_PANEL_STYLE, '').trim() || null);
            this.ownsSquareStyle = false;
        }

        const actors = global.blur_my_shell?._panel_blur?.actors_list
            ?.find(entry => entry.widgets?.panel === panel);
        const setStraight = target => {
            if (!target)
                return;
            if (target.static_blur)
                target.widgets?.background?.setStraightCorners?.(true);
            else
                target.pipeline?.set_straight_corners?.(true);
            const rounded = target.rounded_pipeline ?? target.pipeline?.roundedPipeline;
            rounded?.setStraightCorners?.(true);
        };
        const restoreStraight = (target, prev) => {
            if (!target)
                return;
            if (target.static_blur)
                target.widgets?.background?.setStraightCorners?.(prev);
            else
                target.pipeline?.set_straight_corners?.(prev);
            const rounded = target.rounded_pipeline ?? target.pipeline?.roundedPipeline;
            rounded?.setStraightCorners?.(prev);
        };
        if (this.squareBlur && (!square || this.squareBlur !== actors)) {
            restoreStraight(this.squareBlur, Boolean(this.previousStraightCorners));
            this.squareBlur = null;
        }
        if (square && actors) {
            if (this.squareBlur !== actors) {
                this.previousStraightCorners = Boolean(
                    actors.widgets?.background?.straightCorners ??
                    actors.rounded_pipeline?.straightCorners
                );
                this.squareBlur = actors;
            }
            setStraight(actors);
        }
    }

    _queueLive() {
        if (this.liveIdle) return;
        this.liveIdle = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this.liveIdle = 0;
            this._syncLive();
            return GLib.SOURCE_REMOVE;
        });
    }

    _syncLive() {
        const legacy = Main.extensionManager.lookup(LEGACY);
        if (legacy) {
            const active = [ExtensionState.ACTIVATING, ExtensionState.ACTIVE, ExtensionState.DEACTIVATING];
            if (global.settings.get_strv('enabled-extensions').includes(LEGACY))
                Main.extensionManager.disableExtension(LEGACY);
            if (active.includes(legacy.state))
                return;
        }

        const enabled = this.settings.get_boolean('engine-enabled') && hasEngine();
        this.carousel.setWorkshopEnabled(enabled);
        if (enabled && !this.live) {
            this.live = new LiveWallpaper();
            this._service(true);
        } else if (!enabled && this.live) {
            this._removeLive();
        }
    }

    _service(active) {
        this.serviceOperation = (this.serviceOperation ?? Promise.resolve())
            .then(() => setEngineService(active))
            .catch(error => console.warn(`Wallpaper Carousel: ${error.message}`));
    }

    _removeLive() {
        if (!this.live) return;
        this.live.destroy();
        this.live = null;
        this._service(false);
    }

    _indicator() {
        this.indicator?.destroy();
        this.indicator = null;
        if (!this.settings.get_boolean('show-indicator')) return;
        this.indicator = new PanelMenu.Button(0, 'Wallpapers', true);
        this.indicator.add_child(new St.Icon({icon_name: 'preferences-desktop-wallpaper-symbolic',
            style_class: 'system-status-icon'}));
        const click = new Clutter.ClickGesture();
        click.connect('recognize', () => this.carousel.toggle());
        this.indicator.add_action(click);
        Main.panel.addToStatusArea(this.uuid, this.indicator);
    }

    disable() {
        setWallpaperTransitionHooks(null);
        this.transitions?.destroy();
        this.transitions = null;
        setWallpaperFadeManager(null);
        this.panelWindows.destroy();
        this.panelWindows = null;
        Main.layoutManager.panelBox.disconnect(this.panelHeightChanged);
        Main.panel.disconnect(this.panelStyleChanged);
        if (this.islandCornersIdle)
            GLib.Source.remove(this.islandCornersIdle);
        this.islandCornersIdle = 0;
        this._syncIslandCorners(false);
        Main.panel.remove_style_class_name(ATTACHED_PANEL);
        Main.wm.removeKeybinding('toggle-carousel');
        if (this.liveIdle) GLib.Source.remove(this.liveIdle);
        this.liveIdle = 0;
        this.settings.disconnect(this.engineChanged);
        Main.extensionManager.disconnect(this.extensionChanged);
        Main.sessionMode.disconnect(this.sessionChanged);
        this.rendererBus.unexport();
        this.rendererBus = null;
        this.refreshCancel?.cancel();
        this.rotation?.destroy();
        this.rotation = null;
        this._removeLive();
        if (this.changeId) this.settings.disconnect(this.changeId);
        this.changeId = 0;
        this.indicator?.destroy();
        this.indicator = null;
        this.carousel?.destroy();
        this.carousel = null;
        this.settings = null;
    }
}
