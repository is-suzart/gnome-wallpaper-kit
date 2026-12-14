// Integration adapted from Wayland Wallpaper Engine.
// SPDX-License-Identifier: GPL-3.0-or-later

import {BackgroundClones} from './background-clone.js';
import {InputBridge} from './input.js';
import {ShellOverrides} from './overrides.js';
import {PauseController} from './pause.js';
import {RendererTracker} from './renderer-tracker.js';

export class LiveWallpaper {
    constructor() {
        const changed = () => {
            this.clones.refresh();
            this.pause.update();
            this.input.update();
        };
        this.tracker = new RendererTracker(changed);
        this.clones = new BackgroundClones(monitor => this.tracker.contentFor(monitor));
        this.overrides = new ShellOverrides(background => this.clones.attach(background));
        this.input = new InputBridge(this.tracker);
        this.pause = new PauseController(this.tracker, paused => this.input.setPaused(paused));
        this.clones.attachExisting();
        this.tracker.trackExisting();
        changed();
    }

    setTransitionSuppressed(suppressed) {
        this.clones?.setSuppressed(suppressed);
    }

    destroy() {
        this.pause.destroy();
        this.input.destroy();
        this.overrides.destroy();
        this.clones.destroy();
        this.tracker.destroy();
    }
}
