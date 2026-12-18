// Integration adapted from Wayland Wallpaper Engine.
// SPDX-License-Identifier: GPL-3.0-or-later

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {BackgroundClones} from './background-clone.js';
import {captureRendererFrame} from './frame-capture.js';
import {InputBridge} from './input.js';
import {ShellOverrides} from './overrides.js';
import {PauseController} from './pause.js';
import {RendererTracker} from './renderer-tracker.js';

export class LiveWallpaper {
    constructor() {
        this._staleWindows = new Set();
        const changed = () => {
            const liveSet = new Set(this.tracker.windows);
            for (const win of [...this._staleWindows]) {
                if (!liveSet.has(win))
                    this._staleWindows.delete(win);
            }
            this.clones.refresh();
            this.pause.update();
            this.input.update();
        };
        this.tracker = new RendererTracker(changed);
        this.clones = new BackgroundClones(monitor => this.tracker.contentFor(monitor, this._staleWindows));
        this.overrides = new ShellOverrides(background => this.clones.attach(background));
        this.input = new InputBridge(this.tracker);
        this.pause = new PauseController(this.tracker, paused => this.input.setPaused(paused));
        this.clones.attachExisting();
        this.tracker.trackExisting();
        changed();
    }

    setTransitionSuppressed(suppressed, {markStale = false, clearStale = false} = {}) {
        if (markStale) {
            for (const win of this.tracker.windows)
                this._staleWindows.add(win);
        }
        if (clearStale)
            this._staleWindows.clear();
        this.clones?.setSuppressed(suppressed);
    }

    async captureFrame(frame, cancellable) {
        this.pause.setPreparing(true);
        try {
            return await captureRendererFrame(this.tracker, Main.layoutManager.primaryIndex, frame, cancellable);
        } finally {
            this.pause.setPreparing(false);
        }
    }

    destroy() {
        this._staleWindows.clear();
        this.pause.destroy();
        this.input.destroy();
        this.overrides.destroy();
        this.clones.destroy();
        this.tracker.destroy();
    }
}
