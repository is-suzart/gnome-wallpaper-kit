import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import {createCatalogs} from './catalog.js';
import {ClipboardDialog} from './dialog.js';
import {createKlipy} from './klipy.js';
import {
    ClipboardStore,
    IMAGE_TYPES,
    MAX_IMAGE_BYTES,
    imageItem,
    isSensitiveMimeList,
    mimeForPath,
    parseSingleFileUri,
} from './storage.js';

const TARGET = St.ClipboardType.CLIPBOARD;
const SUPER_V_RE = /^<Super>v$/i;

export class ClipboardModule {
    constructor(ctx) {
        this._ctx = ctx;
    }

    enable() {
        this.settings = this._ctx.getSettings('org.gnome.shell.extensions.nandomo-clipboard');
        this.dir = this._ctx.moduleDir('clipboard');
        this.shellKeybindings = new Gio.Settings({schema_id: 'org.gnome.shell.keybindings'});
        this.claimedSuperV = false;
        this._keybindingRegistered = false;
        this.clip = St.Clipboard.get_default();
        this.selection = global.display.get_selection();
        this.generation = 0;

        this.store = new ClipboardStore(this.settings);
        this.catalogs = createCatalogs(this.dir);
        this.klipy = createKlipy();
        this.dialog = new ClipboardDialog({
            store: this.store,
            catalogs: this.catalogs,
            klipy: this.klipy,
            settings: this.settings,
            clip: this.clip,
            extensionDir: this.dir,
            openPreferences: () => this._ctx.openTweaks('modules'),
        });

        this.indicatorSettingId = this.settings.connect('changed::show-indicator', () => this._syncIndicator());
        this.shortcutSettingId = this.settings.connect('changed::open-clipboard', () => this._syncKeybinding());
        this._syncIndicator();
        this._syncKeybinding();

        this.selectionHandler = this.selection.connect('owner-changed', (_, type, owner) => {
            if (type === Meta.SelectionType.SELECTION_CLIPBOARD)
                this._capture(owner);
        });
    }

    _syncIndicator() {
        this.indicator?.destroy();
        this.indicator = null;
        if (!this.settings.get_boolean('show-indicator')) return;

        this.indicator = new PanelMenu.Button(0.5, 'Área de transferência', true);
        this.indicator.add_child(new St.Icon({
            icon_name: 'edit-paste-symbolic',
            style_class: 'system-status-icon',
        }));
        const click = new Clutter.ClickGesture();
        click.connect('recognize', () => this.dialog.toggle());
        this.indicator.add_action(click);
        Main.panel.addToStatusArea('bocchi-box-clipboard', this.indicator);
    }

    _syncKeybinding() {
        if (this._keybindIdleId) {
            GLib.Source.remove(this._keybindIdleId);
            this._keybindIdleId = 0;
        }
        if (this._keybindingRegistered) {
            Main.wm.removeKeybinding('open-clipboard');
            this._keybindingRegistered = false;
        }
        const shortcuts = this.settings.get_strv('open-clipboard');
        const wantsSuperV = shortcuts.some(s => SUPER_V_RE.test(s));
        let claimedNow = false;

        if (wantsSuperV) {
            const current = this.shellKeybindings.get_strv('toggle-message-tray');
            if (current.some(s => SUPER_V_RE.test(s))) {
                const filtered = current.filter(s => !SUPER_V_RE.test(s));
                this.shellKeybindings.set_strv('toggle-message-tray', filtered.length ? filtered : ['<Super>m']);
                this.claimedSuperV = true;
                claimedNow = true;
            }
        } else if (this.claimedSuperV) {
            this._restoreSuperV();
        }

        const register = () => {
            if (!this.settings || !this.dialog)
                return;
            Main.wm.addKeybinding(
                'open-clipboard',
                this.settings,
                Meta.KeyBindingFlags.NONE,
                Shell.ActionMode.NORMAL | Shell.ActionMode.OVERVIEW | Shell.ActionMode.SYSTEM_MODAL,
                () => {
                    if (this.dialog.isOpen) {
                        this.dialog.close();
                    } else if (
                        Main.actionMode === Shell.ActionMode.NORMAL ||
                        Main.actionMode === Shell.ActionMode.OVERVIEW
                    ) {
                        this.dialog.openDialog();
                    }
                }
            );
            this._keybindingRegistered = true;
        };

        if (claimedNow) {
            // Let Mutter release <Super>v from toggle-message-tray before grabbing it.
            this._keybindIdleId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                this._keybindIdleId = 0;
                register();
                return GLib.SOURCE_REMOVE;
            });
        } else {
            register();
        }
    }

    _restoreSuperV() {
        if (!this.claimedSuperV || !this.shellKeybindings) return;
        const current = this.shellKeybindings.get_strv('toggle-message-tray');
        if (!current.some(s => SUPER_V_RE.test(s)))
            this.shellKeybindings.set_strv('toggle-message-tray', ['<Super>v', ...current]);
        this.claimedSuperV = false;
    }

    _capture(owner) {
        const generation = ++this.generation;
        if (!owner || this.store.paused || Main.sessionMode.isLocked) return;

        const mimetypes = owner.get_mimetypes();
        if (isSensitiveMimeList(mimetypes)) return;

        const mime = IMAGE_TYPES.find(type => mimetypes.includes(type));
        const readText = () => this.clip.get_text(TARGET, (_, text) => {
            if (generation === this.generation && !this.store.paused && !Main.sessionMode.isLocked)
                this.store.rememberText(text);
        });

        if (!mime && mimetypes.includes('text/uri-list')) {
            const pendingTitle = this.store.pendingGifTitle;
            this.store.pendingGifTitle = null;
            this.clip.get_content(TARGET, 'text/uri-list', (_, bytes) => {
                if (generation !== this.generation || this.store.paused || Main.sessionMode.isLocked) return;
                try {
                    const text = bytes ? new TextDecoder().decode(bytes.get_data()) : '';
                    const file = parseSingleFileUri(text);
                    const fileMime = file ? mimeForPath(file.get_path()) : null;
                    if (file && fileMime) {
                        const info = file.query_info('standard::size', Gio.FileQueryInfoFlags.NONE, null);
                        if (info.get_size() > 0 && info.get_size() <= MAX_IMAGE_BYTES) {
                            const [fileBytes] = file.load_bytes(null);
                            const title = pendingTitle || file.get_basename().replace(/\.[^.]+$/, '');
                            const item = imageItem(fileMime, fileBytes, title);
                            if (item) {
                                this.store.remember(item);
                                return;
                            }
                        }
                    }
                } catch {
                    /* Unreadable URI; fall back to text if offered. */
                }
                readText();
            });
            return;
        }

        if (!mime) {
            readText();
            return;
        }

        const pendingTitle = mime === 'image/gif' ? this.store.pendingGifTitle : null;
        if (mime === 'image/gif') this.store.pendingGifTitle = null;

        this.clip.get_content(TARGET, mime, (_, bytes) => {
            if (generation !== this.generation || this.store.paused || Main.sessionMode.isLocked) return;
            try {
                const item = imageItem(mime, bytes && new GLib.Bytes(bytes.get_data()), pendingTitle);
                if (item) {
                    this.store.remember(item);
                    return;
                }
            } catch {
                /* Invalid clipboard image; fall back to text if offered. */
            }
            readText();
        });
    }

    disable() {
        ++this.generation;
        if (this._keybindIdleId) {
            GLib.Source.remove(this._keybindIdleId);
            this._keybindIdleId = 0;
        }
        if (this.selectionHandler) {
            this.selection.disconnect(this.selectionHandler);
            this.selectionHandler = 0;
        }
        if (this.indicatorSettingId) {
            this.settings.disconnect(this.indicatorSettingId);
            this.indicatorSettingId = 0;
        }
        if (this.shortcutSettingId) {
            this.settings.disconnect(this.shortcutSettingId);
            this.shortcutSettingId = 0;
        }
        if (this._keybindingRegistered) {
            Main.wm.removeKeybinding('open-clipboard');
            this._keybindingRegistered = false;
        }
        this._restoreSuperV();
        this.store?.stopGifHelper();
        this.klipy?.close();
        this.dialog?.destroy();
        this.indicator?.destroy();
        this.catalogs?.clear();
        this.dialog = this.indicator = this.store = this.catalogs = this.klipy = null;
        this.clip = this.selection = this.settings = this.shellKeybindings = null;
    }
}
