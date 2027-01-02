import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import St from 'gi://St';

import {TAB_DURATION_MS} from './motion.js';
import {triggerTabFlare} from './haloRing.js';

export class TabIndicator {
    constructor(tabs) {
        this._tabs = tabs;
        this._target = null;
        this._idle = 0;
        this._animating = false;
        this.actor = new St.Widget({
            layout_manager: new Clutter.BinLayout(),
            x_expand: true,
        });
        const layer = new St.Widget({
            layout_manager: new Clutter.FixedLayout(),
            x_expand: true,
            y_expand: true,
            x_align: Clutter.ActorAlign.FILL,
            y_align: Clutter.ActorAlign.FILL,
        });
        this._pill = new St.Widget({
            style_class: 'bocchi-tab-indicator',
            reactive: false,
            visible: false,
        });
        this._layer = layer;
        layer.add_child(this._pill);
        this.actor.add_child(layer);
        this.actor.add_child(tabs);

        this._allocationId = tabs.connect('notify::allocation', () => {
            if (!this._animating)
                this.syncAfterLayout();
        });
    }

    setColor(color) {
        this._pill.set_style(`background-color: ${color};`);
    }

    syncAfterLayout() {
        if (this._idle)
            return;
        this._idle = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._idle = 0;
            this.select(this._target);
            return GLib.SOURCE_REMOVE;
        });
    }

    select(target, animate = false) {
        if (this._idle) {
            GLib.Source.remove(this._idle);
            this._idle = 0;
        }
        this._target = target;
        const rect = this._measure(target);
        if (!rect)
            return;

        this.stop();
        if (!animate || !this._pill.visible || !St.Settings.get().enable_animations) {
            this._pill.set_position(rect.x, rect.y);
            this._pill.set_size(rect.width, rect.height);
            this._pill.visible = true;
            return;
        }

        this._animating = true;
        this._pill.ease({
            ...rect,
            duration: TAB_DURATION_MS,
            mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
            onComplete: () => {
                this._animating = false;
                this.syncAfterLayout();
            },
        });
    }

    _measure(target) {
        if (!target)
            return null;
        const allocation = target.get_allocation_box();
        const width = Math.round(allocation.get_width());
        const height = Math.round(allocation.get_height());
        if (!(width > 0 && height > 0))
            return null;
        let x = 0;
        let y = 0;
        let actor = target;
        while (actor && actor !== this.actor) {
            const box = actor.get_allocation_box();
            x += box.get_x();
            y += box.get_y();
            actor = actor.get_parent();
        }
        if (actor !== this.actor || !Number.isFinite(x) || !Number.isFinite(y))
            return null;
        return {x: Math.round(x), y: Math.round(y), width, height};
    }

    pulse(target, palette) {
        const rect = this._measure(target);
        if (rect && this._layer)
            triggerTabFlare(this._layer, rect, palette);
    }

    stop() {
        this._animating = false;
        this._pill.remove_all_transitions();
    }

    destroy() {
        this.stop();
        if (this._idle)
            GLib.Source.remove(this._idle);
        this._idle = 0;
        this._tabs.disconnect(this._allocationId);
        // The containing view owns actor and its children.
    }
}
