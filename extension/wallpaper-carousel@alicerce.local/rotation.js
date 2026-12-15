import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {currentUri} from './background.js';
import {listFavorites, pickRandomFavorite} from './favorites.js';
import {isRenderer} from './live/renderer.js';
import {applyWallpaper} from './wallpaper.js';
import {captureWorkshop, engineState, isWorkshopStill, playWorkshop, showStatic} from './workshop.js';

const BOOT_MARKER = 'wallpaper-carousel-boot-rotated';
const LAST_ROTATION_FILE = 'wallpaper-carousel-last-rotation';

function runtimeFile(name) {
    return Gio.File.new_for_path(GLib.build_filenamev([GLib.get_user_runtime_dir(), name]));
}

export async function activateWallpaperItem(item, cancellable, onProgress = null) {
    let still = item;
    let activate = showStatic;
    let expectNewRenderer = true;
    if (item.id) {
        onProgress?.('Preparando um quadro para as cores e a tela de login…');
        still = await captureWorkshop(item, cancellable);
        if (item.type === 'web') {
            activate = () => showStatic(item);
        } else {
            activate = () => playWorkshop(item, still.keepProperties);
            expectNewRenderer = !still.keepProperties;
        }
    }
    await applyWallpaper(still, cancellable, activate, {expectNewRenderer});
    return still;
}

export class FavoriteRotation {
    constructor(settings, publish, {isWorkshopEnabled, isCarouselOpen}) {
        this.settings = settings;
        this.publish = publish;
        this.isWorkshopEnabled = isWorkshopEnabled;
        this.isCarouselOpen = isCarouselOpen;
        this._signals = [];
        this._sessionSignal = 0;
        this._bootTimerId = 0;
        this._timerId = 0;
        this._running = false;
        this._cancel = null;
        this._publishCancel = null;
        this._destroyed = false;
    }

    enable() {
        for (const key of ['random-on-boot', 'rotate-favorites', 'rotate-interval', 'favorites']) {
            this._signals.push(
                this.settings.connect(`changed::${key}`, () => this._reschedule())
            );
        }
        this._sessionSignal = Main.sessionMode.connect('updated', () => {
            if (!Main.sessionMode.isLocked)
                this._reschedule();
        });

        if (this.settings.get_boolean('random-on-boot') && !runtimeFile(BOOT_MARKER).query_exists(null)) {
            this._bootTimerId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 3, () => {
                this._bootTimerId = 0;
                if (this._destroyed || Main.sessionMode.isLocked)
                    return GLib.SOURCE_REMOVE;
                this._writeMarker(BOOT_MARKER, `${Math.floor(Date.now() / 1000)}\n`);
                this.rotateNow({reason: 'boot'}).catch(error =>
                    console.warn(`Wallpaper Carousel (boot): ${error.message}`));
                return GLib.SOURCE_REMOVE;
            });
        }
        this._reschedule();
    }

    noteManualApply() {
        this._writeLastRotation(Math.floor(Date.now() / 1000));
        this._reschedule();
    }

    _writeMarker(name, content) {
        try {
            GLib.file_set_contents(runtimeFile(name).get_path(), content);
        } catch (error) {
            console.warn(`Wallpaper Carousel: ${error.message}`);
        }
    }

    _readLastRotation() {
        try {
            const path = runtimeFile(LAST_ROTATION_FILE).get_path();
            if (!GLib.file_test(path, GLib.FileTest.EXISTS))
                return 0;
            const [ok, bytes] = GLib.file_get_contents(path);
            if (!ok) return 0;
            const value = Number.parseInt(new TextDecoder().decode(bytes).trim(), 10);
            return Number.isFinite(value) ? value : 0;
        } catch {
            return 0;
        }
    }

    _writeLastRotation(timestamp) {
        this._writeMarker(LAST_ROTATION_FILE, `${timestamp}\n`);
    }

    _hasFullscreenApp() {
        try {
            return global.display.list_all_windows().some(
                win => !isRenderer(win) && win.is_fullscreen() && !win.minimized
            );
        } catch {
            return false;
        }
    }

    _clearTimer() {
        if (this._timerId) {
            GLib.Source.remove(this._timerId);
            this._timerId = 0;
        }
    }

    _reschedule(delayOverride = null) {
        this._clearTimer();
        if (this._destroyed || Main.sessionMode.isLocked)
            return;
        if (!this.settings.get_boolean('rotate-favorites'))
            return;
        if (!this.settings.get_strv('favorites').length)
            return;

        let delay = delayOverride;
        if (delay === null) {
            const intervalSec = Math.max(60, this.settings.get_int('rotate-interval') * 60);
            const now = Math.floor(Date.now() / 1000);
            let last = this._readLastRotation();
            if (!last) {
                last = now;
                this._writeLastRotation(now);
            }
            delay = Math.max(5, last + intervalSec - now);
        }

        this._timerId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, delay, () => {
            this._timerId = 0;
            if (this._destroyed || !this.settings.get_boolean('rotate-favorites'))
                return GLib.SOURCE_REMOVE;
            if (Main.sessionMode.isLocked || this.isCarouselOpen() || this._hasFullscreenApp()) {
                this._reschedule(60);
                return GLib.SOURCE_REMOVE;
            }
            this.rotateNow({reason: 'timer'})
                .catch(error => console.warn(`Wallpaper Carousel (rotação): ${error.message}`))
                .finally(() => this._reschedule());
            return GLib.SOURCE_REMOVE;
        });
    }

    async _currentFavoriteKey(cancellable) {
        const uri = currentUri();
        if (this.isWorkshopEnabled()) {
            const engine = await engineState(cancellable).catch(() => null);
            if (engine && (engine.animated || isWorkshopStill(uri)) && engine.current_id)
                return `workshop:${engine.current_id}`;
        }
        if (uri) {
            try {
                const path = Gio.File.new_for_uri(uri).get_path();
                if (path) return `local:${path}`;
            } catch {
                // Ignore invalid URIs.
            }
        }
        return null;
    }

    async rotateNow({reason = 'manual'} = {}) {
        if (this._destroyed || this._running)
            return false;
        this._running = true;
        this._cancel?.cancel();
        const cancel = new Gio.Cancellable();
        this._cancel = cancel;
        try {
            const {images} = await listFavorites(this.settings, this.isWorkshopEnabled(), cancel);
            if (this._destroyed || cancel.is_cancelled())
                return false;
            if (!images.length) {
                if (reason === 'manual')
                    Main.notify('Wallpaper Carousel', 'Adicione pelo menos um wallpaper aos favoritos primeiro.');
                return false;
            }
            const currentKey = await this._currentFavoriteKey(cancel);
            if (this._destroyed || cancel.is_cancelled())
                return false;
            const choice = pickRandomFavorite(images, currentKey);
            if (!choice)
                return false;
            const still = await activateWallpaperItem(choice, cancel);
            if (this._destroyed || cancel.is_cancelled())
                return false;
            this._writeLastRotation(Math.floor(Date.now() / 1000));
            if (this.settings.get_boolean('sync-gdm')) {
                this._publishCancel?.cancel();
                const publishCancel = new Gio.Cancellable();
                this._publishCancel = publishCancel;
                this.publish(still, publishCancel).catch(error => {
                    if (!publishCancel.is_cancelled())
                        console.warn(`Wallpaper Carousel (GDM): ${error.message}`);
                });
            }
            if (reason === 'manual')
                this._reschedule();
            return true;
        } finally {
            if (this._cancel === cancel)
                this._cancel = null;
            this._running = false;
        }
    }

    destroy() {
        this._destroyed = true;
        if (this._bootTimerId) {
            GLib.Source.remove(this._bootTimerId);
            this._bootTimerId = 0;
        }
        this._clearTimer();
        this._cancel?.cancel();
        this._publishCancel?.cancel();
        for (const id of this._signals)
            this.settings.disconnect(id);
        this._signals = [];
        if (this._sessionSignal) {
            Main.sessionMode.disconnect(this._sessionSignal);
            this._sessionSignal = 0;
        }
    }
}
