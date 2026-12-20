// Geometry metrics for the Bocchi Dock. Pure functions only: no actors, no signals.

const ICON_MIN = 28;
const ICON_MAX = 60;
const ICON_FLOOR = 26;
const SLOT_INSET = 3;
const GROUP_GAP = 4;
const SPAN_RATIO = {horizontal: 0.86, vertical: 0.80};

// key -> [min, max, fallback]
const INT_KEYS = {
    'icon-size': [ICON_MIN, ICON_MAX, 42],
    'dock-padding': [0, 24, 8],
    'item-spacing': [0, 20, 4],
    'edge-margin': [0, 48, 12],
};

function clamp(value, min, max) {
    return Math.max(min, Math.min(max, value));
}

/** Reads an integer key, tolerating schemas compiled before the key existed. */
export function readInt(settings, key) {
    const range = INT_KEYS[key];
    if (!settings || !range)
        return 0;
    try {
        if (settings.settings_schema && !settings.settings_schema.has_key(key))
            return range[2];
        return clamp(Math.round(settings.get_int(key)), range[0], range[1]);
    } catch {
        return range[2];
    }
}

export function readDockMetrics(settings) {
    return {
        iconSize: readInt(settings, 'icon-size'),
        padding: readInt(settings, 'dock-padding'),
        spacing: readInt(settings, 'item-spacing'),
        edgeMargin: readInt(settings, 'edge-margin'),
    };
}

/** Side of the square hover slot that holds one app icon. */
export function slotSize(iconSize) {
    return iconSize + SLOT_INSET * 2;
}

/** Gap between the apps block and the launcher / media slots. */
export function groupGap(metrics) {
    return metrics.spacing + GROUP_GAP;
}

/** Space taken by the visible media widget (compact embedded slot or capsule). */
export function mediaReserve({vertical, mode}) {
    if (mode === 'capsule')
        return vertical ? 78 : 210;
    if (mode === 'embedded')
        return vertical ? 66 : 64;
    return 0;
}

export function appsSpan(count, iconSize, spacing) {
    const n = Math.max(1, count);
    return n * slotSize(iconSize) + (n - 1) * spacing;
}

/** Base icon size, shrunk only when the dock would not fit the monitor. */
export function computeIconSize({metrics, count, vertical, monitor, mediaMode, launcherVisible}) {
    const base = metrics.iconSize;
    if (!monitor)
        return base;
    const n = Math.max(1, count);
    const ratio = vertical ? SPAN_RATIO.vertical : SPAN_RATIO.horizontal;
    const span = (vertical ? monitor.height : monitor.width) * ratio;
    const gap = groupGap(metrics);
    const media = mediaReserve({vertical, mode: mediaMode});
    const fixed = metrics.padding * 2 +
        (media ? media + gap : 0) +
        (launcherVisible ? slotSize(base) + gap : 0);

    if (fixed + appsSpan(n, base, metrics.spacing) <= span)
        return base;

    const room = span - fixed - (n - 1) * metrics.spacing;
    return clamp(Math.floor(room / n) - SLOT_INSET * 2, ICON_FLOOR, base);
}
