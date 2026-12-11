import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {imageActor, loadPreview} from './images.js';

export default class GreeterBackground extends Extension {
    enable() {
        if (!Main.sessionMode.isGreeter) return;
        this.generation = 0;
        this._loadAppearance();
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

    _loadAppearance() {
        try {
            const [found, bytes] = GLib.file_get_contents(this.dir.get_child('appearance.json').get_path());
            if (!found) return;
            const {stylesheet} = JSON.parse(new TextDecoder().decode(bytes));
            if (!stylesheet) return;
            const file = Gio.File.new_for_path(stylesheet);
            const theme = St.ThemeContext.get_for_stage(global.stage).get_theme();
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
        if (this.appearanceStylesheet)
            this.appearanceTheme.unload_stylesheet(this.appearanceStylesheet);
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
