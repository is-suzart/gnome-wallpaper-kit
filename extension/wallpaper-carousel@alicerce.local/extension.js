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
import {Carousel} from './carousel.js';
import {publishGreeter} from './greeter.js';
import {LiveWallpaper} from './live/controller.js';
import {FavoriteRotation} from './rotation.js';
import {hasEngine, setEngineService} from './workshop.js';

const LEGACY = 'wayland-wallpaperengine@bhuwanjoshi-01.github.io';
const LIVE_INTERFACE = '<node><interface name="org.alicerce.WallpaperCarousel">' +
    '<method name="RendererReady"><arg type="b" direction="out"/></method>' +
    '<method name="RotateNow"/>' +
    '</interface></node>';

export default class WallpaperCarousel extends Extension {
    enable() {
        this.settings = this.getSettings();
        this.rotation = new FavoriteRotation(this.settings, publishGreeter, {
            isWorkshopEnabled: () => this.settings.get_boolean('engine-enabled') && hasEngine(),
            isCarouselOpen: () => !this.carousel?.closed,
        });
        this.carousel = new Carousel(this.settings, () => this.openPreferences(), publishGreeter, {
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
        });
        this.rendererBus.export(Gio.DBus.session, '/org/alicerce/WallpaperCarousel');
        Main.wm.addKeybinding('toggle-carousel', this.settings, Meta.KeyBindingFlags.NONE,
            Shell.ActionMode.NORMAL | Shell.ActionMode.OVERVIEW, () => this.carousel.toggle());
        this._indicator();
        this._queueLive();
        this.rotation.enable();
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
        Main.wm.removeKeybinding('toggle-carousel');
        if (this.liveIdle) GLib.Source.remove(this.liveIdle);
        this.liveIdle = 0;
        this.settings.disconnect(this.engineChanged);
        Main.extensionManager.disconnect(this.extensionChanged);
        Main.sessionMode.disconnect(this.sessionChanged);
        this.rendererBus.unexport();
        this.rendererBus = null;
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
