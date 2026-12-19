import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {NotesWindow} from './notesWindow.js';

const APP_ID = 'com.bocchi.Notes';

export class NotesModule {
    constructor(ctx) {
        this._ctx = ctx;
    }

    enable() {
        this._settings = this._ctx.getSettings('org.gnome.shell.extensions.bocchi-notes');
        this._windows = new Map();
        this._mapId = global.window_manager.connect_after('map', (_manager, actor) =>
            this._track(actor.meta_window));
        for (const actor of global.get_window_actors())
            this._track(actor.meta_window);

        Main.wm.addKeybinding('open-notes', this._settings, Meta.KeyBindingFlags.IGNORE_AUTOREPEAT,
            Shell.ActionMode.NORMAL | Shell.ActionMode.OVERVIEW, () => this._toggle());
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

    _toggle() {
        const activeWorkspace = global.workspace_manager.get_active_workspace();
        const tracked = [...this._windows.entries()];

        const visibleHere = tracked.find(([win]) =>
            !win.minimized && win.located_on_workspace(activeWorkspace));
        if (visibleHere) {
            visibleHere[0].delete(global.get_current_time());
            return;
        }

        if (tracked.length > 0) {
            const [win, presentation] = tracked[0];
            if (Main.overview.visible)
                Main.overview.hide();
            if (!win.located_on_workspace(activeWorkspace))
                win.change_workspace(activeWorkspace);
            if (win.minimized)
                win.unminimize();
            if (presentation.isDrawer)
                presentation.mapped();
            else
                this._spawnDrawer();
            return;
        }

        this._spawnDrawer();
    }

    _spawnDrawer() {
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
        if (this._mapId)
            global.window_manager.disconnect(this._mapId);
        this._mapId = 0;
        for (const presentation of this._windows.values())
            presentation.destroy();
        this._windows.clear();
        this._windows = null;
        this._settings = null;
    }
}
