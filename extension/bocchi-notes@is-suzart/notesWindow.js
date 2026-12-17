import Clutter from 'gi://Clutter';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

const DRAWER_TITLE = 'Ryo · Painel';
const EDGE = 14;

export class NotesWindow {
    constructor(window, onClosed) {
        this._window = window;
        this._actor = window.get_compositor_private();
        this._a11y = St.Settings.get();
        this._signals = [
            [window, window.connect('notify::title', () => this._syncMode())],
            [window, window.connect('position-changed', () => this._syncBlur())],
            [window, window.connect('size-changed', () => this._syncBlur())],
            [window, window.connect('unmanaged', () => {
                this.destroy(false);
                onClosed();
            })],
            [this._actor, this._actor.connect('notify::mapped', () => this._syncBlur())],
            [this._a11y, this._a11y.connect('notify::high-contrast', () => this._syncBlur())],
            [Main.layoutManager, Main.layoutManager.connect('monitors-changed', () => {
                if (this._drawer)
                    this._placeDrawer();
            })],
        ];
        this._syncMode();
    }

    _syncMode() {
        const drawer = this._window.title === DRAWER_TITLE;
        if (drawer === this._drawer)
            return;

        if (drawer) {
            if (this._drawer === false)
                this._windowedFrame = this._window.get_frame_rect();
            this._wasAbove = this._window.is_above();
            this._drawer = true;
            this._window.make_above();
            this._placeDrawer();
            this._syncBlur();
            Main.activateWindow(this._window);
        } else {
            if (this._drawer)
                this._leaveDrawer();
            this._drawer = false;
        }
    }

    mapped() {
        if (!this._drawer)
            return;

        this._placeDrawer();
        this._syncBlur();
        Main.activateWindow(this._window);
    }

    _workArea() {
        return Main.layoutManager.getWorkAreaForMonitor(global.display.get_current_monitor());
    }

    _placeDrawer() {
        const area = this._workArea();
        const width = Math.min(482, area.width - 2 * EDGE);
        const height = area.height - 2 * EDGE;
        this._window.move_resize_frame(false, area.x + area.width - width - EDGE,
            area.y + EDGE, width, height);
    }

    _leaveDrawer() {
        this._destroyBlur();
        if (!this._wasAbove)
            this._window.unmake_above();

        if (this._windowedFrame) {
            const frame = this._windowedFrame;
            this._window.move_resize_frame(false, frame.x, frame.y, frame.width, frame.height);
        } else {
            const area = this._workArea();
            const width = Math.min(760, area.width - 2 * EDGE);
            const height = Math.min(620, area.height - 2 * EDGE);
            this._window.move_resize_frame(false, area.x + Math.round((area.width - width) / 2),
                area.y + Math.round((area.height - height) / 2), width, height);
        }
        this._windowedFrame = null;
    }

    _syncBlur() {
        const parent = this._actor.get_parent();
        if (!this._drawer || !this._actor.mapped || this._a11y.high_contrast || !parent) {
            this._destroyBlur();
            return;
        }

        if (!this._blur) {
            this._blur = new Clutter.Actor({reactive: false});
            this._blur.add_effect(new Shell.BlurEffect({mode: Shell.BlurMode.BACKGROUND, radius: 36}));
            parent.insert_child_below(this._blur, this._actor);
        }
        const frame = this._window.get_frame_rect();
        // Stay inside the curved GTK window corners.
        const inset = 7;
        this._blur.set_position(frame.x + inset, frame.y + inset);
        this._blur.set_size(Math.max(1, frame.width - 2 * inset),
            Math.max(1, frame.height - 2 * inset));
    }

    _destroyBlur() {
        this._blur?.destroy();
        this._blur = null;
    }

    destroy(restore = true) {
        for (const [object, id] of this._signals)
            object.disconnect(id);
        if (restore && this._drawer)
            this._leaveDrawer();
        else
            this._destroyBlur();
    }
}
