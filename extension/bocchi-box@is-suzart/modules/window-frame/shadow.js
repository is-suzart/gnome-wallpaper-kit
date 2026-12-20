import Cairo from 'cairo';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {isDesktopWindow, isRenderer} from '../carousel/live/renderer.js';

const PAD = 44;
const RADIUS = 12;
const FRAME_FILE = GLib.build_filenamev([GLib.get_user_config_dir(), 'wallpaper-carousel', 'style.json']);

function roundedRect(cr, x, y, width, height, radius) {
    radius = Math.min(radius, width / 2, height / 2);
    cr.newSubPath();
    cr.arc(x + width - radius, y + radius, radius, -Math.PI / 2, 0);
    cr.arc(x + width - radius, y + height - radius, radius, 0, Math.PI / 2);
    cr.arc(x + radius, y + height - radius, radius, Math.PI / 2, Math.PI);
    cr.arc(x + radius, y + radius, radius, Math.PI, 3 * Math.PI / 2);
    cr.closePath();
}

function paintShadow(area) {
    const [width, height] = area.get_surface_size();
    const w = width - PAD * 2;
    const h = height - PAD * 2;
    if (w <= 0 || h <= 0)
        return;

    const cr = area.get_context();
    try {
        // Keep the interior transparent, including for apps that use glass blur.
        cr.rectangle(0, 0, width, height);
        roundedRect(cr, PAD, PAD, w, h, RADIUS);
        cr.setFillRule(Cairo.FillRule.EVEN_ODD);
        cr.clip();
        cr.setFillRule(Cairo.FillRule.WINDING);

        // Thin overlapping layers produce a soft falloff and an underside bias.
        for (let spread = 30; spread >= 0; spread--) {
            const alpha = .023 * (1 - spread / 31);
            roundedRect(cr, PAD - spread, PAD + 11 - spread,
                w + spread * 2, h + spread * 2, RADIUS + spread);
            cr.setSourceRGBA(0, 0, 0, alpha);
            cr.fill();
        }
        for (let spread = 9; spread >= 0; spread--) {
            roundedRect(cr, PAD - spread, PAD + 3 - spread,
                w + spread * 2, h + spread * 2, RADIUS + spread);
            cr.setSourceRGBA(0, 0, 0, .022 * (1 - spread / 10));
            cr.fill();
        }
    } finally {
        cr.$dispose();
    }
}

function disconnect(signals) {
    for (const [object, id] of signals)
        object.disconnect(id);
    signals.length = 0;
}

export class FocusedWindowShadow {
    constructor() {
        this._file = Gio.File.new_for_path(FRAME_FILE);
        this._monitor = null;
        this._read = null;
        this._shadow = null;
        this._signals = [];
        this._windowSignals = [];
        this._window = null;
        this._actor = null;
    }

    enable() {
        try {
            this._monitor = this._file.monitor_file(Gio.FileMonitorFlags.WATCH_MOVES, null);
            this._monitor.connect('changed', () => this._load());
        } catch (error) {
            console.warn(`Bocchi Box (moldura): ${error.message}`);
        }
        this._load();
    }

    disable() {
        this._monitor?.cancel();
        this._monitor = null;
        this._read?.cancel();
        this._read = null;
        this._stop();
    }

    _load() {
        this._read?.cancel();
        const read = new Gio.Cancellable();
        this._read = read;
        this._file.load_contents_async(read, (file, result) => {
            if (read.is_cancelled())
                return;
            this._read = null;
            let style;
            try {
                const [, content] = file.load_contents_finish(result);
                style = JSON.parse(new TextDecoder().decode(content));
            } catch {
                style = null;
            }
            if (style?.window_frame === 'shadow')
                this._start();
            else
                this._stop();
        });
    }

    _start() {
        if (this._shadow)
            return;
        this._shadow = new St.DrawingArea({
            name: 'bocchi-window-shadow', reactive: false, visible: false,
        });
        this._shadow.connect('repaint', paintShadow);
        global.window_group.add_child(this._shadow);
        const update = () => this._update();
        this._signals = [
            [global.display, global.display.connect('notify::focus-window', () => this._track())],
            [global.display, global.display.connect('restacked', update)],
            [global.workspace_manager, global.workspace_manager.connect('active-workspace-changed', update)],
            [Main.overview, Main.overview.connect('showing', update)],
            [Main.overview, Main.overview.connect('hidden', update)],
            [Main.sessionMode, Main.sessionMode.connect('updated', update)],
        ];
        this._track();
    }

    _stop() {
        disconnect(this._signals);
        disconnect(this._windowSignals);
        this._window = null;
        this._actor = null;
        this._shadow?.destroy();
        this._shadow = null;
    }

    _track() {
        disconnect(this._windowSignals);
        this._window = global.display.focus_window;
        this._actor = this._window?.get_compositor_private() ?? null;
        const win = this._window;
        const actor = this._actor;
        if (actor) {
            const update = () => this._update();
            for (const signal of ['position-changed', 'size-changed', 'notify::fullscreen',
                'notify::maximized-horizontally', 'notify::maximized-vertically', 'notify::minimized'])
                this._windowSignals.push([win, win.connect(signal, update)]);
            for (const signal of ['notify::mapped', 'notify::scale-x', 'notify::scale-y'])
                this._windowSignals.push([actor, actor.connect(signal, update)]);
            this._windowSignals.push([win, win.connect('unmanaged', () => {
                disconnect(this._windowSignals);
                this._window = null;
                this._actor = null;
                this._shadow.hide();
            })]);
        }
        this._update();
    }

    _update() {
        const win = this._window;
        const actor = this._actor;
        const group = global.window_group;
        const type = win?.get_window_type();
        if (!actor || !actor.mapped || actor.get_parent() !== group ||
            actor.scale_x !== 1 || actor.scale_y !== 1 ||
            ![Meta.WindowType.NORMAL, Meta.WindowType.DIALOG, Meta.WindowType.MODAL_DIALOG].includes(type) ||
            win.minimized || win.is_fullscreen() || win.maximized_horizontally || win.maximized_vertically ||
            isDesktopWindow(win) || isRenderer(win) || !win.showing_on_its_workspace() ||
            Main.overview.visible || Main.sessionMode.isLocked) {
            this._shadow.hide();
            return;
        }
        const rect = win.get_frame_rect();
        this._shadow.set_position(rect.x - PAD, rect.y - PAD);
        this._shadow.set_size(rect.width + PAD * 2, rect.height + PAD * 2);
        if (this._shadow.get_next_sibling() !== actor)
            group.set_child_below_sibling(this._shadow, actor);
        this._shadow.show();
    }
}
