// Wayland Wallpaper Engine - finding the renderer windows and keeping them out of the way
// SPDX-License-Identifier: GPL-3.0-or-later

import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {bufferFillsMonitor, contentActor, isRenderer, windowBuffer} from './renderer.js';

// How often to check for a full-size frame. There is no time limit: a
// renderer started on the lock screen draws nothing until the session is unlocked.
const CONTENT_POLL_MS = 50;

// Picking skips non-reactive actors, so pointer input falls through to
// whatever is below (desktop icons, the background).
function makeUnreactive(actor) {
    actor.reactive = false;
    actor.get_children().forEach(makeUnreactive);
}

// One renderer window. Its clones in the backgrounds are what the user sees;
// the window itself must never get in the way: sticky, at the bottom of the
// stack, invisible, click-through, never focused, and minimized once it has
// drawn its first frame.
class RendererWindow {
    constructor(win, {onChanged, onUnmanaged}) {
        this.win = win;
        this._onChanged = onChanged;
        this._contentWaitId = 0;
        this.ready = false;
        this._actorSignals = new Map();
        this._signals = [
            win.connect('notify::minimized', () => this._hide()),
            win.connect_after('shown', () => this._hide()),
            win.connect('focus', () => this._giveAwayFocus()),
            win.connect_after('raised', () => win.lower()),
            win.connect('unmanaged', () => onUnmanaged(this)),
        ];

        win.stick();
        // fullscreen while visible would hide panels and docks
        if (win.is_fullscreen() && !win.minimized)
            win.unmake_fullscreen();
        win.lower();
        this._makeInputTransparent();
        if (win.has_focus())
            this._giveAwayFocus();
        this._hide();
    }

    destroy() {
        this._stopContentWait();
        this._signals.forEach(id => this.win.disconnect(id));
        this._signals = [];
        for (const [actor, ids] of this._actorSignals)
            ids.forEach(id => actor.disconnect(id));
        this._actorSignals.clear();
    }

    _makeInputTransparent() {
        const actor = this.win.get_compositor_private();
        if (!actor)
            return;
        makeUnreactive(actor);
        if (this._actorSignals.size > 0)
            return;
        // surface actors can be added later (subsurfaces)
        const surfaceContainer = actor.get_first_child();
        for (const parent of surfaceContainer ? [actor, surfaceContainer] : [actor]) {
            this._actorSignals.set(parent, [
                parent.connect('child-added', (_parent, child) => makeUnreactive(child)),
                parent.connect('destroy', () => this._actorSignals.delete(parent)),
            ]);
        }
    }

    _giveAwayFocus() {
        const time = global.get_current_time();
        // get_tab_list leaves out renderer windows (see overrides.js)
        const next = global.display.get_tab_list(Meta.TabList.NORMAL_ALL, null)
            .find(w => w !== this.win && !w.minimized);
        if (next)
            next.activate(time);
        else
            global.display.unset_input_focus(time);
    }

    // Once a client has drawn a buffer it can be hidden and made fullscreen,
    // but the desktop keeps its static background until the full-size frame.
    _hide() {
        const actor = this.win.get_compositor_private();
        if (!actor) {
            this._waitForContent();
            return;
        }
        // clones paint with their own opacity
        actor.opacity = 0;

        const buffer = windowBuffer(actor);
        if (buffer) {
            if (!this.win.minimized)
                this.win.minimize();
            // Only while minimized: GNOME moves and resizes a normal window
            // whenever the work area changes (panels, lock screen), which makes
            // the wallpaper jump. A fullscreen window always covers its monitor,
            // and a minimized one does not hide the panels.
            if (!this.win.is_fullscreen())
                this.win.make_fullscreen();
            if (!bufferFillsMonitor(this.win, buffer)) {
                this._waitForContent();
                this._setReady(false);
                return;
            }
            this._stopContentWait();
            this._setReady(true, buffer);
            return;
        }

        // It has to be mapped once to get a buffer; until then it is at the
        // bottom, invisible and click-through, and must not be fullscreen.
        this._makeInputTransparent();
        if (this.win.is_fullscreen())
            this.win.unmake_fullscreen();
        if (this.win.minimized)
            this.win.unminimize();

        this._waitForContent();
        this._setReady(false);
    }

    _setReady(ready, buffer = null) {
        if (ready !== this.ready) {
            this.ready = ready;
            if (ready)
                console.log(`[wayland-wallpaperengine] Displaying ${buffer.get_width()}×${buffer.get_height()} wallpaper`);
            this._onChanged();
        }
    }

    _waitForContent() {
        if (this._contentWaitId)
            return;
        this._contentWaitId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, CONTENT_POLL_MS, () => {
            this._contentWaitId = 0;
            this._hide();
            return GLib.SOURCE_REMOVE;
        });
    }

    _stopContentWait() {
        if (this._contentWaitId) {
            GLib.Source.remove(this._contentWaitId);
            this._contentWaitId = 0;
        }
    }
}

export class RendererTracker {
    constructor(onChanged) {
        this._onChanged = onChanged;
        this._renderers = new Map();
        // windows that may still turn out to be renderers: Wayland clients
        // can set their app_id and title after the window is created
        this._candidates = new Map();
        this._windowCreatedId = global.display.connect('window-created', (_display, win) => this._track(win));
    }

    destroy() {
        global.display.disconnect(this._windowCreatedId);
        for (const win of [...this._candidates.keys()])
            this._forgetCandidate(win);
        for (const renderer of this._renderers.values())
            renderer.destroy();
        this._renderers.clear();
    }

    trackExisting() {
        global.display.list_all_windows().forEach(win => this._track(win));
    }

    get windows() {
        return [...this._renderers.keys()];
    }

    isReady(win) {
        return this._renderers.get(win)?.ready ?? false;
    }

    // The renderer shown on a monitor: that monitor's own renderer, else any.
    windowFor(monitor, exclude = null) {
        const withActor = this.windows.filter(win =>
            (!exclude || !exclude.has(win)) && win.get_compositor_private());
        return withActor.find(w => w.get_monitor() === monitor) ?? withActor[0] ?? null;
    }

    // The surface to show on a monitor.
    contentFor(monitor, exclude = null) {
        const win = this.windowFor(monitor, exclude);
        const actor = win?.get_compositor_private();
        return actor && this.isReady(win) ? contentActor(actor) : null;
    }

    _track(win) {
        if (this._renderers.has(win) || this._candidates.has(win))
            return;
        if (isRenderer(win)) {
            this._manage(win);
            return;
        }
        const recheck = () => {
            if (!isRenderer(win))
                return;
            this._forgetCandidate(win);
            this._manage(win);
        };
        this._candidates.set(win, [
            win.connect('notify::wm-class', recheck),
            win.connect('notify::title', recheck),
            win.connect('unmanaged', () => this._forgetCandidate(win)),
        ]);
    }

    _forgetCandidate(win) {
        this._candidates.get(win).forEach(id => win.disconnect(id));
        this._candidates.delete(win);
    }

    _manage(win) {
        // each renderer gets its own monitor, in launch order (one renderer per monitor)
        const claimed = new Set(this.windows.map(w => w.get_monitor()));
        const primary = Main.layoutManager.primaryIndex;
        const indices = [...Array(global.display.get_n_monitors()).keys()];
        const free = indices.includes(primary) && !claimed.has(primary)
            ? primary : indices.find(i => !claimed.has(i));
        if (free !== undefined && win.get_monitor() !== free)
            win.move_to_monitor(free);

        this._renderers.set(win, new RendererWindow(win, {
            onChanged: () => this._onChanged(),
            onUnmanaged: renderer => {
                renderer.destroy();
                this._renderers.delete(win);
                this._onChanged();
            },
        }));
        this._onChanged();
    }
}
