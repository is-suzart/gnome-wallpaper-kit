import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {NotesWindow} from './notesWindow.js';

const APP_ID = 'com.bocchi.Notes';

export default class BocchiNotes extends Extension {
    enable() {
        this._settings = this.getSettings();
        this._windows = new Map();
        this._mapId = global.window_manager.connect_after('map', (_manager, actor) =>
            this._track(actor.meta_window));
        for (const actor of global.get_window_actors())
            this._track(actor.meta_window);

        Main.wm.addKeybinding('open-notes', this._settings, Meta.KeyBindingFlags.IGNORE_AUTOREPEAT,
            Shell.ActionMode.NORMAL | Shell.ActionMode.OVERVIEW, () => this._open());
    }

    _track(window) {
        if (window.get_gtk_application_id() !== APP_ID)
            return;

        const existing = this._windows.get(window);
        if (existing) {
            existing.mapped();
            return;
        }

        const presentation = new NotesWindow(window, () => this._windows.delete(window));
        this._windows.set(window, presentation);
    }

    _open() {
        const program = GLib.find_program_in_path('bocchi-notes') ??
            GLib.build_filenamev([GLib.get_home_dir(), '.local', 'bin', 'bocchi-notes']);
        try {
            if (Main.overview.visible)
                Main.overview.hide();
            Gio.Subprocess.new([program, '--drawer'], Gio.SubprocessFlags.NONE);
        } catch (error) {
            Main.notify('Ryo', 'Não foi possível abrir o editor.');
            console.error(error);
        }
    }

    disable() {
        Main.wm.removeKeybinding('open-notes');
        global.window_manager.disconnect(this._mapId);
        for (const presentation of this._windows.values())
            presentation.destroy();
        this._windows.clear();
        this._windows = null;
        this._settings = null;
    }
}
