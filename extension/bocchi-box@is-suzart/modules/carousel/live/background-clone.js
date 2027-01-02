// Wayland Wallpaper Engine - the live copy of the renderer inside GNOME's backgrounds
// SPDX-License-Identifier: GPL-3.0-or-later

import Clutter from 'gi://Clutter';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import St from 'gi://St';
import {RoundedClipEffect} from '../../../bento/roundedClip.js';

// A Clutter.Clone scales its source to its own allocation while painting, but
// reports the source's unscaled paint volume. When the clone is bigger than
// the source (cover scaling of a renderer smaller than the monitor), partial
// redraws of the extra area would skip it. Report the allocation instead.
const CoverClone = GObject.registerClass(
class CoverClone extends Clutter.Clone {
    vfunc_get_paint_volume(volume) {
        return volume.set_from_allocation(this);
    }
});

// Container for the clone inside a Meta.BackgroundActor.
//
// * It reports no preferred size: overview backgrounds size themselves
//   height-for-width (to keep the monitor's shape), and a child with a real
//   size would override that and squash the workspace previews.
// * It lays the clone out itself, like CSS background-size: cover. Doing this
//   in vfunc_allocate keeps it inside one layout pass; resizing the child from
//   an allocation signal re-queues layout forever and Clutter then never
//   paints it.
const CloneHolder = GObject.registerClass(
class CloneHolder extends Clutter.Actor {
    _init(monitorIndex) {
        super._init({x_expand: true, y_expand: true, reactive: false, clip_to_allocation: true});
        this.monitorIndex = monitorIndex;
        this._clone = new CoverClone({reactive: false});
        this.add_child(this._clone);
        this._source = null;
        this._sourceSignals = [];
        this._bgActor = null;
        this._bgContentSignal = 0;
        this._content = null;
        this._clipRadiusSignal = 0;
        this._clipEffect = null;
        this.connect('destroy', () => {
            this._untrackSource();
            this._untrackBackgroundClip();
        });
    }

    trackBackgroundClip(backgroundActor) {
        this._untrackBackgroundClip();
        if (!backgroundActor)
            return;
        this._bgActor = backgroundActor;
        this._bgContentSignal = backgroundActor.connect('notify::content', () => this._bindContentClip());
        this._bindContentClip();
    }

    _bindContentClip() {
        if (this._content && this._clipRadiusSignal) {
            try {
                this._content.disconnect(this._clipRadiusSignal);
            } catch {
                /* Already disposed. */
            }
            this._clipRadiusSignal = 0;
        }
        this._content = this._bgActor?.content ?? null;
        if (this._content) {
            this._clipRadiusSignal = this._content.connect(
                'notify::rounded-clip-radius',
                () => this._syncClipRadius()
            );
        }
        this._syncClipRadius();
    }

    _syncClipRadius() {
        const raw = this._content?.rounded_clip_radius ?? 0;
        const radius = Number.isFinite(raw) ? raw : 0;
        if (radius > 0.5) {
            if (!this._clipEffect) {
                this._clipEffect = new RoundedClipEffect(radius);
                this.add_effect_with_name('bocchi-live-bg-clip', this._clipEffect);
            } else {
                this._clipEffect.radius = radius;
            }
        } else if (this._clipEffect) {
            try {
                this.remove_effect_by_name('bocchi-live-bg-clip');
            } catch {
                /* Already removed. */
            }
            this._clipEffect = null;
        }
    }

    _untrackBackgroundClip() {
        if (this._content && this._clipRadiusSignal) {
            try {
                this._content.disconnect(this._clipRadiusSignal);
            } catch {
                /* Already disposed. */
            }
            this._clipRadiusSignal = 0;
        }
        this._content = null;
        if (this._bgActor && this._bgContentSignal) {
            try {
                this._bgActor.disconnect(this._bgContentSignal);
            } catch {
                /* Already disposed. */
            }
            this._bgContentSignal = 0;
        }
        this._bgActor = null;
        if (this._clipEffect) {
            try {
                this.remove_effect_by_name('bocchi-live-bg-clip');
            } catch {
                /* Already removed. */
            }
            this._clipEffect = null;
        }
    }

    setSource(source, animate = false) {
        if (this._clone.source === source) {
            this.visible = source !== null;
            return;
        }
        this.remove_transition('opacity');
        this._untrackSource();
        this._clone.source = source;
        if (source)
            this._trackSource(source);
        const fadeIn = source && animate && St.Settings.get().reduced_motion !== St.ReducedMotion.REDUCE;
        // The cached still underneath stays visible until the renderer is
        // ready. Fresh background actors inherit the already visible source.
        this.opacity = fadeIn ? 0 : 255;
        this.visible = source !== null;
        this.queue_relayout();
        if (fadeIn) {
            this.ease({
                opacity: 255,
                duration: 420,
                mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            });
        }
    }

    _trackSource(source) {
        this._source = source;
        this._sourceSignals = [
            source.connect('notify::width', () => this.queue_relayout()),
            source.connect('notify::height', () => this.queue_relayout()),
            source.connect('destroy', () => {
                this._source = null;
                this._sourceSignals = [];
            }),
        ];
    }

    _untrackSource() {
        this._sourceSignals.forEach(id => this._source.disconnect(id));
        this._sourceSignals = [];
        this._source = null;
    }

    vfunc_get_preferred_width(_forHeight) {
        return [0, 0];
    }

    vfunc_get_preferred_height(_forWidth) {
        return [0, 0];
    }

    vfunc_allocate(box) {
        this.set_allocation(box);

        const [width, height] = [box.get_width(), box.get_height()];
        const source = this._clone.source;
        let [w, h] = [width, height];
        if (source && source.width > 0 && source.height > 0) {
            const scale = Math.max(width / source.width, height / source.height);
            [w, h] = [Math.ceil(source.width * scale), Math.ceil(source.height * scale)];
        }
        const x = Math.floor((width - w) / 2);
        const y = Math.floor((height - h) / 2);
        this._clone.allocate(new Clutter.ActorBox({x1: x, y1: y, x2: x + w, y2: y + h}));
    }
});

// Puts a clone into every Meta.BackgroundActor: the desktop, the overview
// workspaces, the lock screen, and backgrounds other extensions create (e.g.
// blur-my-shell). New ones arrive through attach(), called by the
// BackgroundManager override in overrides.js.
export class BackgroundClones {
    constructor(sourceFor) {
        this._sourceFor = sourceFor;
        // CloneHolder -> the background actor's layout manager before we replaced it
        this._holders = new Map();
        this._suppressed = false;
    }

    setSuppressed(suppressed) {
        const next = Boolean(suppressed);
        if (this._suppressed === next)
            return;
        this._suppressed = next;
        if (!next)
            this.refresh();
    }

    destroy() {
        for (const [holder, originalLayout] of [...this._holders]) {
            const backgroundActor = holder.get_parent();
            holder.destroy();
            backgroundActor.layout_manager = originalLayout;
        }
        this._holders.clear();
    }

    attachExisting() {
        const visit = actor => {
            if (actor instanceof Meta.BackgroundActor)
                this.attach(actor);
            else
                actor.get_children().forEach(visit);
        };
        visit(global.stage);
    }

    attach(backgroundActor) {
        if (backgroundActor.get_children().some(child => child instanceof CloneHolder))
            return;
        const holder = new CloneHolder(backgroundActor.monitor);
        this._holders.set(holder, backgroundActor.layout_manager);
        holder.connect('destroy', () => this._holders.delete(holder));
        backgroundActor.layout_manager = new Clutter.BinLayout();
        backgroundActor.add_child(holder);
        holder.trackBackgroundClip(backgroundActor);
        holder.setSource(this._suppressed ? null : this._sourceFor(holder.monitorIndex));
    }

    refresh() {
        if (this._suppressed)
            return;
        for (const holder of this._holders.keys()) {
            const parent = holder.get_parent();
            if (parent?._wcTransitioningOut)
                continue;
            holder.setSource(this._sourceFor(holder.monitorIndex), true);
        }
    }
}
