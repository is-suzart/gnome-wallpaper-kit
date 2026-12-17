import Clutter from 'gi://Clutter';

import {RoundedClipEffect} from './roundedClip.js';

/**
 * Shared rounded-corner media clip helper for GNOME Shell actors.
 *
 * St `border-radius` does not clip child Clutter actors, and `clip_to_allocation` only clips
 * to a sharp rectangle. Attaching RoundedClipEffect clips images, covers, and thumbnails
 * cleanly inside the parent card's border-radius (even under 2D skew/scale transforms).
 */
export function applyRoundedMediaClip(actor, radius = 10) {
    if (!actor)
        return null;
    actor.clip_to_allocation = true;
    const existing = actor.get_effect('bocchi-rounded-media');
    if (existing) {
        existing.radius = radius;
        return existing;
    }
    const effect = new RoundedClipEffect(radius);
    actor.add_effect_with_name('bocchi-rounded-media', effect);
    return effect;
}

export function createRoundedMediaFrame(radius = 10, props = {}) {
    const frame = new Clutter.Actor({
        clip_to_allocation: true,
        ...props,
    });
    applyRoundedMediaClip(frame, radius);
    return frame;
}
