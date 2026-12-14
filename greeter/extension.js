import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {imageActor, loadPreview} from './images.js';

const DYNAMIC_THEME_DIR = '/var/lib/wallpaper-carousel/theme';
const DYNAMIC_THEME_CSS = `${DYNAMIC_THEME_DIR}/gnome-shell.css`;
const MAX_STYLESHEET_BYTES = 4 * 1024 * 1024;

export default class GreeterBackground extends Extension {
    enable() {
        if (!Main.sessionMode.isGreeter) return;
        this.generation = 0;
        this.appearanceStylesheet = null;
        this.appearanceTheme = null;
        this.themeMonitor = null;
        this.themeTimer = 0;
        this._setupAppearance();
        const parent = Main.screenShield.actor.get_children()
            .find(actor => actor.name === 'lockDialogGroup');
        // Version-specific actor lookup fails closed: normal GDM stays untouched.
        if (!parent) return;
        // Cover the incumbent background before the first asynchronous image read completes.
        this.layer = new St.Widget({reactive: false, style: 'background-color: #10171c;',
            layout_manager: new Clutter.BinLayout()});
        this.layer.add_constraint(new Clutter.BindConstraint({source: parent,
            coordinate: Clutter.BindCoordinate.ALL}));
        parent.insert_child_at_index(this.layer, 0);
        const folder = Gio.File.new_for_path('/var/lib/wallpaper-carousel/images');
        this.monitor = folder.monitor_directory(Gio.FileMonitorFlags.NONE, null);
        this.monitor.connect('changed', () => {
            if (this.timer) GLib.source_remove(this.timer);
            this.timer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 180, () => {
                this.timer = 0;
                this._reload();
                return GLib.SOURCE_REMOVE;
            });
        });
        this._reload();
    }

    _readAppearanceConfig() {
        try {
            const [found, bytes] = GLib.file_get_contents(this.dir.get_child('appearance.json').get_path());
            if (!found) return null;
            return JSON.parse(new TextDecoder().decode(bytes));
        } catch (error) {
            if (!error.matches?.(GLib.FileError, GLib.FileError.NOENT))
                console.warn(`Bocchi Tweaks GDM: ${error.message}`);
            return null;
        }
    }

    _validRegularStylesheet(path) {
        try {
            const file = Gio.File.new_for_path(path);
            const info = file.query_info('standard::type,standard::size',
                Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null);
            if (info.get_file_type() !== Gio.FileType.REGULAR || info.get_size() > MAX_STYLESHEET_BYTES)
                return null;
            return file;
        } catch {
            return null;
        }
    }

    _setupAppearance() {
        const cfg = this._readAppearanceConfig();
        const staticOnly = cfg && cfg.dynamic === false && Boolean(cfg.stylesheet);
        this._loadAppearance(cfg);
        if (staticOnly)
            return;
        try {
            const dir = Gio.File.new_for_path(DYNAMIC_THEME_DIR);
            if (!dir.query_exists(null))
                return;
            this.themeMonitor = dir.monitor_directory(Gio.FileMonitorFlags.NONE, null);
            this.themeMonitor.connect('changed', () => {
                if (this.themeTimer) GLib.source_remove(this.themeTimer);
                this.themeTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 200, () => {
                    this.themeTimer = 0;
                    this._loadAppearance(this._readAppearanceConfig());
                    return GLib.SOURCE_REMOVE;
                });
            });
        } catch (error) {
            console.warn(`Bocchi Tweaks GDM (theme monitor): ${error.message}`);
        }
    }

    _loadAppearance(cfg = null) {
        try {
            const staticOnly = cfg && cfg.dynamic === false && Boolean(cfg.stylesheet);
            let file = null;
            if (!staticOnly)
                file = this._validRegularStylesheet(DYNAMIC_THEME_CSS);
            if (!file && cfg?.stylesheet)
                file = this._validRegularStylesheet(cfg.stylesheet);

            const theme = St.ThemeContext.get_for_stage(global.stage).get_theme();
            if (this.appearanceStylesheet && this.appearanceTheme) {
                try {
                    this.appearanceTheme.unload_stylesheet(this.appearanceStylesheet);
                } catch {
                    // Ignore if theme was replaced.
                }
                this.appearanceStylesheet = null;
                this.appearanceTheme = null;
            }
            if (!file)
                return;
            theme.load_stylesheet(file);
            this.appearanceStylesheet = file;
            this.appearanceTheme = theme;
        } catch (error) {
            if (!error.matches?.(GLib.FileError, GLib.FileError.NOENT))
                console.warn(`Bocchi Tweaks GDM: ${error.message}`);
        }
    }

    async _reload() {
        const version = ++this.generation;
        this.cancel?.cancel();
        this.cancel = new Gio.Cancellable();
        const cancel = this.cancel;
        const file = Gio.File.new_for_path('/var/lib/wallpaper-carousel/images/current.png');
        try {
            const info = file.query_info('standard::type,standard::size',
                Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, cancel);
            if (info.get_file_type() !== Gio.FileType.REGULAR || info.get_size() > 40000000)
                return;
            const pixbuf = await loadPreview(file, cancel, 3840, 2160);
            if (!this.layer || cancel.is_cancelled() || version !== this.generation) return;
            this.layer.destroy_all_children();
            const image = imageActor(pixbuf, global.stage.width, global.stage.height);
            image.add_constraint(new Clutter.BindConstraint({source: this.layer,
                coordinate: Clutter.BindCoordinate.ALL}));
            this.layer.add_child(image);
            const shade = new St.Widget({style: 'background-color: rgba(0,0,0,0.35);',
                reactive: false, x_expand: true, y_expand: true});
            this.layer.add_child(shade);
        } catch (error) {
            // Missing/corrupt image keeps the stock login functional, with no modal or grab.
            if (!cancel.is_cancelled()) console.warn(`Wallpaper Carousel GDM: ${error.message}`);
        }
    }

    disable() {
        if (this.themeTimer) GLib.source_remove(this.themeTimer);
        this.themeTimer = 0;
        this.themeMonitor?.cancel();
        this.themeMonitor = null;
        if (this.appearanceStylesheet && this.appearanceTheme) {
            try {
                this.appearanceTheme.unload_stylesheet(this.appearanceStylesheet);
            } catch {
                // Ignore if already unloaded.
            }
        }
        this.appearanceStylesheet = null;
        this.appearanceTheme = null;
        this.generation++;
        this.cancel?.cancel();
        this.cancel = null;
        if (this.timer) GLib.source_remove(this.timer);
        this.timer = 0;
        this.monitor?.cancel();
        this.monitor = null;
        this.layer?.destroy();
        this.layer = null;
    }
}
