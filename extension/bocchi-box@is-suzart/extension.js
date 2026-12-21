import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';

import {QuickAudioMixer} from './modules/audio/quickAudio.js';
import {AuthDialogModule} from './modules/auth/index.js';
import {BluetoothBatteryController} from './modules/bt-battery/btBatteryView.js';
import {CarouselModule} from './modules/carousel/index.js';
import {ClipboardModule} from './modules/clipboard/index.js';
import {DockModule} from './modules/dock/index.js';
import {BocchiIsland} from './modules/island/island.js';
import {NotesModule} from './modules/notes/index.js';
import {NotificationsModule} from './modules/notifications/index.js';
import {BocchiOsdManager} from './modules/osd/osd.js';
import {ProfileAvatar} from './modules/profile/avatar.js';
import {QuickTogglesModule} from './modules/quick-toggles/index.js';
import {SwitcherModule} from './modules/switcher/index.js';
import {FocusedWindowShadow} from './modules/window-frame/shadow.js';

const MODULE_SPECS = [
    {
        id: 'carousel',
        key: 'enable-carousel',
        create: ctx => new CarouselModule(ctx),
    },
    {
        id: 'island',
        key: 'enable-island',
        create: ctx => {
            let instance = null;
            return {
                enable() {
                    const settings = ctx.getSettings('org.gnome.shell.extensions.bocchi-island');
                    instance = new BocchiIsland(settings, () => ctx.openTweaks('modules'));
                },
                disable() {
                    instance?.destroy();
                    instance = null;
                },
            };
        },
    },
    {
        id: 'audio',
        key: 'enable-audio',
        create: () => {
            let instance = null;
            return {
                enable() {
                    instance = new QuickAudioMixer();
                },
                disable() {
                    instance?.destroy();
                    instance = null;
                },
            };
        },
    },
    {
        id: 'bt-battery',
        key: 'enable-bt-battery',
        create: ctx => {
            let instance = null;
            return {
                enable() {
                    const settings = ctx.getSettings('org.gnome.shell.extensions.bocchi-bt-battery');
                    instance = new BluetoothBatteryController(
                        'bocchi-box-bt-battery',
                        settings,
                        () => ctx.openTweaks('modules')
                    );
                },
                disable() {
                    instance?.destroy();
                    instance = null;
                },
            };
        },
    },
    {
        id: 'switcher',
        key: 'enable-switcher',
        create: () => new SwitcherModule(),
    },
    {
        id: 'osd',
        key: 'enable-osd',
        create: () => {
            let instance = null;
            return {
                enable() {
                    instance = new BocchiOsdManager();
                },
                disable() {
                    instance?.destroy();
                    instance = null;
                },
            };
        },
    },
    {
        id: 'clipboard',
        key: 'enable-clipboard',
        create: ctx => new ClipboardModule(ctx),
    },
    {
        id: 'notes',
        key: 'enable-notes',
        create: ctx => new NotesModule(ctx),
    },
    {
        id: 'dock',
        key: 'enable-dock',
        create: ctx => new DockModule(ctx),
    },
    {
        id: 'profile-avatar',
        key: 'enable-profile-avatar',
        create: ctx => new ProfileAvatar(() => ctx.openTweaks('profile')),
    },
    {
        id: 'quick-toggles',
        key: 'enable-quick-toggles',
        create: () => new QuickTogglesModule(),
    },
    {
        id: 'notifications',
        key: 'enable-notifications',
        create: () => new NotificationsModule(),
    },
    {
        id: 'auth',
        key: 'enable-auth',
        create: () => new AuthDialogModule(),
    },
];

export default class BocchiBoxExtension extends Extension {
    enable() {
        this._boxSettings = this.getSettings('org.gnome.shell.extensions.bocchi-box');
        this._active = new Map();
        this._signalIds = [];
        this._windowShadow = new FocusedWindowShadow();
        this._windowShadow.enable();

        this._ctx = {
            uuid: this.uuid,
            dir: this.dir,
            moduleDir: name => this.dir.get_child('modules').get_child(name),
            getSettings: schemaId => this.getSettings(schemaId),
            openTweaks: (tab = 'modules') => this._openTweaks(tab),
            openPreferences: () => this.openPreferences(),
        };

        for (const spec of MODULE_SPECS) {
            this._signalIds.push(
                this._boxSettings.connect(`changed::${spec.key}`, () => this._syncModule(spec))
            );
            this._syncModule(spec);
        }
    }

    _syncModule(spec) {
        const want = this._boxSettings.get_boolean(spec.key);
        const running = this._active.get(spec.id);

        if (want && !running) {
            try {
                const mod = spec.create(this._ctx);
                mod.enable();
                this._active.set(spec.id, mod);
            } catch (error) {
                console.error(`Bocchi Box [${spec.id}] enable failed: ${error.message}`, error);
            }
        } else if (!want && running) {
            this._active.delete(spec.id);
            try {
                running.disable();
            } catch (error) {
                console.error(`Bocchi Box [${spec.id}] disable failed: ${error.message}`, error);
            }
        }
    }

    _openTweaks(tab = 'modules') {
        const tweaks = GLib.build_filenamev([GLib.get_home_dir(), '.local', 'bin', 'bocchi-tweaks']);
        if (GLib.file_test(tweaks, GLib.FileTest.IS_EXECUTABLE)) {
            try {
                const argv = tab ? [tweaks, '--tab', tab] : [tweaks];
                Gio.Subprocess.new(argv, Gio.SubprocessFlags.NONE);
                return;
            } catch (error) {
                console.warn(`Bocchi Box (tweaks): ${error.message}`);
            }
        }
        this.openPreferences();
    }

    disable() {
        this._windowShadow?.disable();
        this._windowShadow = null;
        for (const id of this._signalIds || [])
            this._boxSettings?.disconnect(id);
        this._signalIds = [];

        for (const spec of [...MODULE_SPECS].reverse()) {
            const mod = this._active?.get(spec.id);
            if (!mod)
                continue;
            this._active.delete(spec.id);
            try {
                mod.disable();
            } catch (error) {
                console.error(`Bocchi Box [${spec.id}] disable failed: ${error.message}`, error);
            }
        }
        this._active?.clear();
        this._active = null;
        this._ctx = null;
        this._boxSettings = null;
    }
}
