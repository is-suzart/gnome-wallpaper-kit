import Clutter from 'gi://Clutter';
import St from 'gi://St';

function animationsEnabled() {
    try {
        return St.Settings.get().enable_animations !== false;
    } catch {
        return true;
    }
}

/**
 * Adds Bocchi Material tactile hover/press micro-scale feedback to any St.Button or Clutter.Actor.
 */
export function bindTactileButton(actor, {
    hoverScale = 1.04,
    pressScale = 0.94,
    hoverMs = 120,
    pressMs = 75,
} = {}) {
    if (!actor || actor._bocchiTactileBound)
        return actor;
    actor._bocchiTactileBound = true;
    actor.set_pivot_point(0.5, 0.5);

    let pressed = false;
    let hovered = false;

    const applyScale = (target, duration) => {
        if (!animationsEnabled()) {
            actor.remove_transition('scale-x');
            actor.remove_transition('scale-y');
            actor.set_scale(1.0, 1.0);
            return;
        }
        actor.ease({
            scale_x: target,
            scale_y: target,
            duration,
            mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
        });
    };

    const sync = duration => {
        if (!actor.reactive || actor.has_style_pseudo_class?.('insensitive')) {
            applyScale(1.0, hoverMs);
            return;
        }
        const target = pressed ? pressScale : (hovered ? hoverScale : 1.0);
        applyScale(target, duration);
    };

    actor.connect('notify::hover', () => {
        hovered = Boolean(actor.hover);
        if (!hovered)
            pressed = false;
        sync(hoverMs);
    });
    actor.connect('button-press-event', () => {
        pressed = true;
        sync(pressMs);
        return Clutter.EVENT_PROPAGATE;
    });
    actor.connect('button-release-event', () => {
        pressed = false;
        sync(hoverMs);
        return Clutter.EVENT_PROPAGATE;
    });
    actor.connect('leave-event', () => {
        hovered = false;
        pressed = false;
        sync(hoverMs);
        return Clutter.EVENT_PROPAGATE;
    });

    return actor;
}

/**
 * Directional slide + fade-in transition for swappable Bento rows/cards (e.g. Daily/Hourly, CPU/RAM).
 */
export function animateSwap(actor, dir = 1, {distance = 14, duration = 180} = {}) {
    if (!actor || !animationsEnabled())
        return;
    actor.remove_transition('opacity');
    actor.remove_transition('translation-x');
    actor.opacity = 0;
    actor.translation_x = dir * distance;
    actor.ease({
        opacity: 255,
        translation_x: 0,
        duration,
        mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
    });
}
