// Canonical shared OKLCH palette & Bocchi Material Bento token helpers.
// Source of truth: shared/palette.js (synced into extensions via scripts/sync-shared.sh).

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

const COLOR_RE = /@define-color\s+(wc_[0-9a-z_]+)\s+#([0-9a-fA-F]{6})\s*;/g;

const DARK_FALLBACK = {
    surface: '#1d222b',
    card: '#252b36',
    cardAlt: '#2e3644',
    deep: '#171b22',
    fg: '#f3f6fa',
    muted: '#aeb8c6',
    accent: '#88bbe4',
    accentSoft: '#5f94c4',
    secondary: '#c89dbf',
    light: false,
};

const LIGHT_FALLBACK = {
    surface: '#f4f6f9',
    card: '#ffffff',
    cardAlt: '#e8edf3',
    deep: '#e1e7ef',
    fg: '#1a2028',
    muted: '#576270',
    accent: '#3b7bb5',
    accentSoft: '#5a94c9',
    secondary: '#8f5f8a',
    light: true,
};

export function hexToRgb(hex) {
    const clean = (hex || '#88bbe4').replace('#', '');
    return [
        parseInt(clean.slice(0, 2), 16) / 255,
        parseInt(clean.slice(2, 4), 16) / 255,
        parseInt(clean.slice(4, 6), 16) / 255,
    ];
}

export function hexToRgbaCss(hex, alpha) {
    const [r, g, b] = hexToRgb(hex);
    return `rgba(${Math.round(r * 255)}, ${Math.round(g * 255)}, ${Math.round(b * 255)}, ${alpha})`;
}

export function contrastOnHex(hex) {
    const [r, g, b] = hexToRgb(hex);
    const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    return lum > 0.54 ? '#15181e' : '#f8fafc';
}

export function blendHex(hexA, hexB, t = 0.25) {
    const [r1, g1, b1] = hexToRgb(hexA);
    const [r2, g2, b2] = hexToRgb(hexB);
    const k = Math.max(0, Math.min(1, t));
    const toHex = v => Math.round(Math.max(0, Math.min(1, v)) * 255).toString(16).padStart(2, '0');
    return `#${toHex(r1 + (r2 - r1) * k)}${toHex(g1 + (g2 - g1) * k)}${toHex(b1 + (b2 - b1) * k)}`;
}

export function bocchiSurfaceCss(pal, alphaDark = 0.56, alphaLight = 0.80) {
    const bg = hexToRgbaCss(pal.surface, pal.light ? alphaLight : alphaDark);
    const border = hexToRgbaCss(pal.fg, pal.light ? 0.14 : 0.14);
    return `background-color: ${bg}; border: 1px solid ${border};`;
}

export function bocchiCardCss(pal) {
    const bg = hexToRgbaCss(pal.card, pal.light ? 0.84 : 0.56);
    const border = hexToRgbaCss(pal.fg, pal.light ? 0.10 : 0.09);
    return `background-color: ${bg}; border: 1px solid ${border};`;
}

export function bocchiAccentCardCss(pal) {
    const tinted = blendHex(pal.card, pal.accent, pal.light ? 0.24 : 0.26);
    const bg = hexToRgbaCss(tinted, pal.light ? 0.86 : 0.58);
    const border = hexToRgbaCss(pal.accent, pal.light ? 0.40 : 0.36);
    return `background-color: ${bg}; border: 1px solid ${border};`;
}

export function bocchiTonalPillCss(pal, active = false) {
    if (active) {
        return `background-color: ${hexToRgbaCss(pal.accent, pal.light ? 0.24 : 0.22)}; ` +
            `color: ${pal.accent}; border: none;`;
    }
    return `background-color: ${hexToRgbaCss(pal.cardAlt, pal.light ? 0.90 : 0.78)}; ` +
        `color: ${pal.fg}; border: none;`;
}

export class PaletteWatcher {
    constructor(onChange, tag = 'Bocchi') {
        this._onChange = onChange;
        this._tag = tag;
        this._iface = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
        this._ifaceId = this._iface.connect('changed::color-scheme', () => this._schedule());
        this._stateDir = GLib.build_filenamev([GLib.get_user_state_dir(), 'wallpaper-carousel-palette']);
        this._palettePath = GLib.build_filenamev([this._stateDir, 'current', 'palette.css']);
        this._monitor = null;
        this._timerId = 0;
        this.palette = this._read();

        try {
            if (GLib.file_test(this._stateDir, GLib.FileTest.IS_DIR)) {
                this._monitor = Gio.File.new_for_path(this._stateDir).monitor_directory(
                    Gio.FileMonitorFlags.WATCH_MOVES, null
                );
                this._monitorId = this._monitor.connect('changed', () => this._schedule());
            }
        } catch (error) {
            console.warn(`${this._tag} (palette): ${error.message}`);
        }
    }

    _schedule() {
        if (this._timerId)
            GLib.Source.remove(this._timerId);
        this._timerId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 180, () => {
            this._timerId = 0;
            this.palette = this._read();
            this._onChange?.(this.palette);
            return GLib.SOURCE_REMOVE;
        });
    }

    _read() {
        const isLight = this._iface.get_string('color-scheme') === 'default';
        const base = {...(isLight ? LIGHT_FALLBACK : DARK_FALLBACK)};
        try {
            if (!GLib.file_test(this._palettePath, GLib.FileTest.EXISTS))
                return base;
            const [ok, bytes] = GLib.file_get_contents(this._palettePath);
            if (!ok)
                return base;
            const text = new TextDecoder().decode(bytes);
            const map = {};
            for (const match of text.matchAll(COLOR_RE))
                map[match[1]] = `#${match[2]}`;
            if (!Object.keys(map).length)
                return base;

            const surface = map.wc_292e38 ?? map.wc_313744 ?? base.surface;
            const [sr, sg, sb] = hexToRgb(surface);
            const lum = 0.2126 * sr + 0.7152 * sg + 0.0722 * sb;
            const light = lum > 0.55;
            return {
                surface: map.wc_292e38 ?? base.surface,
                card: map.wc_313744 ?? base.card,
                cardAlt: map.wc_404859 ?? base.cardAlt,
                deep: map.wc_23272f ?? base.deep,
                fg: map.wc_f9fafb ?? (light ? '#1a2028' : '#f3f6fa'),
                muted: map.wc_d4dbe3 ?? (light ? '#576270' : '#aeb8c6'),
                accent: map.wc_83b9b8 ?? base.accent,
                accentSoft: map.wc_63a6a5 ?? map.wc_83b9b8 ?? base.accentSoft,
                secondary: map.wc_secondary ?? map.wc_83b9b8 ?? base.secondary,
                light,
            };
        } catch {
            return base;
        }
    }

    destroy() {
        if (this._timerId) {
            GLib.Source.remove(this._timerId);
            this._timerId = 0;
        }
        if (this._monitor) {
            if (this._monitorId)
                this._monitor.disconnect(this._monitorId);
            this._monitor.cancel();
            this._monitor = null;
        }
        if (this._ifaceId) {
            this._iface.disconnect(this._ifaceId);
            this._ifaceId = 0;
        }
        this._iface = null;
    }
}
