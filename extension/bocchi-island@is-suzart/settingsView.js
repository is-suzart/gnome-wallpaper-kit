import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {contrastOnHex, hexToRgbaCss} from './palette.js';

const TRANSITIONS = [
    {id: 'zoom', label: 'Zoom'},
    {id: 'circular', label: 'Circular'},
    {id: 'diagonal', label: 'Diagonal'},
    {id: 'organic', label: 'Orgânico'},
];

const INTENSITIES = [
    {id: 'subtle', label: 'Sutil'},
    {id: 'balanced', label: 'Equilibrado'},
    {id: 'vibrant', label: 'Vibrante'},
];

const POLARITIES = [
    {id: 'dark', label: 'Escuro'},
    {id: 'oled', label: 'OLED'},
    {id: 'light', label: 'Claro'},
];

const PANELS = [
    {id: 'pills', label: 'Pílulas'},
    {id: 'island', label: 'Ilha'},
    {id: 'glass-bar', label: 'Barra'},
    {id: 'ghost', label: 'Fantasma'},
];

const SEED_FALLBACKS = ['#88bbe4', '#c89dbf', '#9ac7a6', '#e0b386'];
const SEED_LABELS = ['Padrão', 'Cor 2', 'Cor 3', 'Cor 4'];

function readJson(path) {
    try {
        if (!GLib.file_test(path, GLib.FileTest.IS_REGULAR))
            return null;
        const [ok, bytes] = GLib.file_get_contents(path);
        if (!ok) return null;
        return JSON.parse(new TextDecoder().decode(bytes));
    } catch {
        return null;
    }
}

function writeJsonAtomic(path, data) {
    const dir = GLib.path_get_dirname(path);
    GLib.mkdir_with_parents(dir, 0o755);
    const tmp = `${path}.tmp`;
    GLib.file_set_contents(tmp, `${JSON.stringify(data, null, 2)}\n`);
    Gio.File.new_for_path(tmp).move(
        Gio.File.new_for_path(path),
        Gio.FileCopyFlags.OVERWRITE,
        null,
        null
    );
}

function loadCarouselSettings() {
    try {
        const schemaDir = GLib.build_filenamev([
            GLib.get_user_data_dir(),
            'gnome-shell', 'extensions',
            'wallpaper-carousel@alicerce.local', 'schemas',
        ]);
        if (!GLib.file_test(schemaDir, GLib.FileTest.IS_DIR))
            return null;
        const source = Gio.SettingsSchemaSource.new_from_directory(
            schemaDir, Gio.SettingsSchemaSource.get_default(), false
        );
        const schema = source.lookup('org.gnome.shell.extensions.wallpaper-carousel', false);
        if (!schema) return null;
        return new Gio.Settings({settings_schema: schema});
    } catch {
        return null;
    }
}

export class SettingsView {
    constructor(palette, closeMenu, openPreferences) {
        this._palette = palette;
        this._closeMenu = closeMenu;
        this._openPreferences = openPreferences;

        this._stylePath = GLib.build_filenamev([
            GLib.get_user_config_dir(), 'wallpaper-carousel', 'style.json',
        ]);
        this._seedsPath = GLib.build_filenamev([
            GLib.get_user_state_dir(), 'wallpaper-carousel-palette', 'current', 'seeds.json',
        ]);

        this._iface = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
        this._carousel = loadCarouselSettings();
        this._carouselSigId = 0;
        this._styleMonitor = null;
        this._styleMonitorId = 0;
        this._reloadTimerId = 0;

        this._style = this._readStyle();
        this._seeds = this._readSeeds();
        this._transition = this._readTransition();

        this._swatchBtns = [];
        this._intensityBtns = new Map();
        this._transitionBtns = new Map();
        this._polarityBtns = new Map();
        this._panelBtns = new Map();
        this._cards = [];

        this.actor = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            style_class: 'bi-settings-root',
            width: 636,
        });

        this._buildColorCard();
        this._buildThemeAndTransitionCard();
        this._buildAppearanceCard();
        this._buildFooter();

        this._setupWatchers();
        this.applyPalette(palette);
    }

    _readStyle() {
        const raw = readJson(this._stylePath);
        return {
            intensity: raw?.intensity || 'balanced',
            polarity: raw?.polarity || 'dark',
            panel: raw?.panel || 'pills',
            seed_index: Number.isInteger(raw?.seed_index) ? raw.seed_index : 0,
        };
    }

    _readSeeds() {
        const raw = readJson(this._seedsPath);
        const swatches = Array.isArray(raw?.swatches) && raw.swatches.length
            ? raw.swatches.slice(0, 4).map((item, i) => {
                const hex = typeof item === 'string'
                    ? item
                    : (typeof item?.hex === 'string' ? item.hex : SEED_FALLBACKS[i]);
                return {
                    index: i,
                    hex: hex.startsWith('#') ? hex : `#${hex}`,
                    label: SEED_LABELS[i] ?? `Cor ${i + 1}`,
                };
            })
            : SEED_FALLBACKS.map((hex, i) => ({index: i, hex, label: SEED_LABELS[i]}));
        return {
            selected: Number.isInteger(raw?.selected) ? raw.selected : this._style.seed_index,
            swatches,
        };
    }

    _readTransition() {
        try {
            if (this._carousel?.settings_schema?.has_key('transition-type'))
                return this._carousel.get_string('transition-type');
        } catch {
            // Fall through to default.
        }
        return 'zoom';
    }

    _patchStyle(patch) {
        const current = readJson(this._stylePath) || {};
        const next = {...current, ...patch};
        try {
            writeJsonAtomic(this._stylePath, next);
        } catch (error) {
            console.warn(`Bocchi Island (settings): ${error.message}`);
            return;
        }
        this._style = {...this._style, ...patch};
        if (patch.polarity) {
            const scheme = patch.polarity === 'light' ? 'default' : 'prefer-dark';
            try {
                if (this._iface.get_string('color-scheme') !== scheme)
                    this._iface.set_string('color-scheme', scheme);
            } catch {
                // Ignore if color-scheme cannot be changed.
            }
        }
        this._syncSelectionStyles();
    }

    _setTransition(id) {
        this._transition = id;
        try {
            if (this._carousel?.settings_schema?.has_key('transition-type'))
                this._carousel.set_string('transition-type', id);
        } catch (error) {
            console.warn(`Bocchi Island (transition): ${error.message}`);
        }
        this._syncSelectionStyles();
    }

    _makeCard() {
        const card = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            style_class: 'bi-settings-card',
            x_expand: true,
        });
        this._cards.push(card);
        return card;
    }

    _makeHeader(iconName, title, rightText = '') {
        const row = new St.BoxLayout({
            style_class: 'bi-settings-header',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        const icon = new St.Icon({
            icon_name: iconName,
            icon_size: 14,
            style_class: 'bi-settings-header-icon',
        });
        const label = new St.Label({
            text: title,
            style_class: 'bi-settings-header-title',
            x_expand: true,
        });
        const badge = new St.Label({
            text: rightText,
            style_class: 'bi-settings-header-badge',
        });
        row.add_child(icon);
        row.add_child(label);
        row.add_child(badge);
        return {row, icon, badge};
    }

    _buildColorCard() {
        const card = this._makeCard();
        const hdr = this._makeHeader('preferences-color-symbolic', 'Cor do wallpaper', '');
        this._colorHeaderIcon = hdr.icon;
        this._colorBadge = hdr.badge;
        card.add_child(hdr.row);

        const swatchesRow = new St.BoxLayout({
            style_class: 'bi-swatches-row',
            x_expand: true,
        });

        for (let i = 0; i < 4; i++) {
            const inner = new St.BoxLayout({
                style_class: 'bi-swatch-item-inner',
                y_align: Clutter.ActorAlign.CENTER,
                x_align: Clutter.ActorAlign.CENTER,
            });
            const dot = new St.Bin({
                style_class: 'bi-swatch-dot',
                y_align: Clutter.ActorAlign.CENTER,
            });
            const check = new St.Icon({
                icon_name: 'object-select-symbolic',
                icon_size: 13,
                visible: false,
            });
            dot.set_child(check);

            const col = new St.BoxLayout({
                orientation: Clutter.Orientation.VERTICAL,
                y_align: Clutter.ActorAlign.CENTER,
            });
            const nameLbl = new St.Label({
                text: SEED_LABELS[i],
                style_class: 'bi-swatch-name',
            });
            const hexLbl = new St.Label({
                text: SEED_FALLBACKS[i].toUpperCase(),
                style_class: 'bi-swatch-hex',
            });
            col.add_child(nameLbl);
            col.add_child(hexLbl);

            inner.add_child(dot);
            inner.add_child(col);

            const btn = new St.Button({
                style_class: 'bi-swatch-btn',
                can_focus: true,
                x_expand: true,
                child: inner,
            });
            btn.connect('clicked', () => {
                this._seeds.selected = i;
                this._patchStyle({seed_index: i});
            });
            this._swatchBtns.push({btn, dot, check, nameLbl, hexLbl, index: i});
            swatchesRow.add_child(btn);
        }

        card.add_child(swatchesRow);
        this.actor.add_child(card);
    }

    _buildThemeAndTransitionCard() {
        const card = this._makeCard();
        const hdr = this._makeHeader('display-brightness-symbolic', 'Tema & Transição');
        this._themeHeaderIcon = hdr.icon;
        card.add_child(hdr.row);

        const transRow = new St.BoxLayout({
            style_class: 'bi-settings-inline-row',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        transRow.add_child(new St.Label({text: 'Transição', style_class: 'bi-settings-row-label'}));
        const transSeg = new St.BoxLayout({style_class: 'bi-seg-row', x_expand: true});
        for (const item of TRANSITIONS) {
            const btn = new St.Button({
                label: item.label,
                style_class: 'bi-seg-btn',
                can_focus: true,
                x_expand: true,
            });
            btn.connect('clicked', () => this._setTransition(item.id));
            this._transitionBtns.set(item.id, btn);
            transSeg.add_child(btn);
        }
        transRow.add_child(transSeg);
        card.add_child(transRow);

        const intRow = new St.BoxLayout({
            style_class: 'bi-settings-inline-row',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        intRow.add_child(new St.Label({text: 'Intensidade', style_class: 'bi-settings-row-label'}));
        const intSeg = new St.BoxLayout({style_class: 'bi-seg-row', x_expand: true});
        for (const item of INTENSITIES) {
            const btn = new St.Button({
                label: item.label,
                style_class: 'bi-seg-btn',
                can_focus: true,
                x_expand: true,
            });
            btn.connect('clicked', () => this._patchStyle({intensity: item.id}));
            this._intensityBtns.set(item.id, btn);
            intSeg.add_child(btn);
        }
        intRow.add_child(intSeg);
        card.add_child(intRow);

        this.actor.add_child(card);
    }

    _buildAppearanceCard() {
        const card = this._makeCard();
        const hdr = this._makeHeader('preferences-desktop-appearance-symbolic', 'Aparência rápida');
        this._appHeaderIcon = hdr.icon;
        card.add_child(hdr.row);

        const polRow = new St.BoxLayout({
            style_class: 'bi-settings-inline-row',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        polRow.add_child(new St.Label({text: 'Modo', style_class: 'bi-settings-row-label'}));
        const polSeg = new St.BoxLayout({style_class: 'bi-seg-row', x_expand: true});
        for (const item of POLARITIES) {
            const btn = new St.Button({
                label: item.label,
                style_class: 'bi-seg-btn',
                can_focus: true,
                x_expand: true,
            });
            btn.connect('clicked', () => this._patchStyle({polarity: item.id}));
            this._polarityBtns.set(item.id, btn);
            polSeg.add_child(btn);
        }
        polRow.add_child(polSeg);
        card.add_child(polRow);

        const panRow = new St.BoxLayout({
            style_class: 'bi-settings-inline-row',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        panRow.add_child(new St.Label({text: 'Painel', style_class: 'bi-settings-row-label'}));
        const panSeg = new St.BoxLayout({style_class: 'bi-seg-row', x_expand: true});
        for (const item of PANELS) {
            const btn = new St.Button({
                label: item.label,
                style_class: 'bi-seg-btn',
                can_focus: true,
                x_expand: true,
            });
            btn.connect('clicked', () => this._patchStyle({panel: item.id}));
            this._panelBtns.set(item.id, btn);
            panSeg.add_child(btn);
        }
        panRow.add_child(panSeg);
        card.add_child(panRow);

        this.actor.add_child(card);
    }

    _buildFooter() {
        const footer = new St.BoxLayout({
            style_class: 'bi-settings-footer',
            x_expand: true,
        });

        this._shuffleBtn = this._makeActionBtn(
            'media-playlist-shuffle-symbolic',
            'Sortear wallpaper',
            () => this._rotateWallpaper()
        );
        this._tweaksBtn = this._makeActionBtn(
            'preferences-system-symbolic',
            'Abrir Bocchi Tweaks',
            () => this._openTweaks()
        );

        footer.add_child(this._shuffleBtn);
        footer.add_child(this._tweaksBtn);
        this.actor.add_child(footer);
    }

    _makeActionBtn(iconName, text, onClick) {
        const box = new St.BoxLayout({
            style_class: 'bi-settings-action-inner',
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
        });
        box.add_child(new St.Icon({icon_name: iconName, icon_size: 14}));
        box.add_child(new St.Label({text, style_class: 'bi-settings-action-label'}));
        const btn = new St.Button({
            style_class: 'bi-settings-action-btn',
            can_focus: true,
            x_expand: true,
            child: box,
        });
        btn.connect('clicked', onClick);
        return btn;
    }

    _rotateWallpaper() {
        Gio.DBus.session.call(
            'org.gnome.Shell', '/org/alicerce/WallpaperCarousel',
            'org.alicerce.WallpaperCarousel', 'RotateNow',
            null, null, Gio.DBusCallFlags.NONE, 1500, null,
            (conn, res) => {
                try {
                    conn.call_finish(res);
                } catch {
                    Main.notify('Bocchi Island', 'Ative o Wallpaper Carousel para sortear wallpapers.');
                }
            }
        );
    }

    _openTweaks() {
        this._closeMenu?.();
        const tweaks = GLib.build_filenamev([GLib.get_home_dir(), '.local', 'bin', 'bocchi-tweaks']);
        if (GLib.file_test(tweaks, GLib.FileTest.IS_EXECUTABLE)) {
            try {
                Gio.Subprocess.new([tweaks], Gio.SubprocessFlags.NONE);
                return;
            } catch (error) {
                console.warn(`Bocchi Island (tweaks): ${error.message}`);
            }
        }
        this._openPreferences?.();
    }

    _setupWatchers() {
        if (this._carousel) {
            try {
                this._carouselSigId = this._carousel.connect('changed::transition-type', () => {
                    this._transition = this._readTransition();
                    this._syncSelectionStyles();
                });
            } catch {
                // Ignore if key unavailable.
            }
        }
        try {
            const dir = GLib.path_get_dirname(this._stylePath);
            GLib.mkdir_with_parents(dir, 0o755);
            this._styleMonitor = Gio.File.new_for_path(dir).monitor_directory(
                Gio.FileMonitorFlags.WATCH_MOVES, null
            );
            this._styleMonitorId = this._styleMonitor.connect('changed', () => this._scheduleReload());
        } catch (error) {
            console.warn(`Bocchi Island (style monitor): ${error.message}`);
        }
    }

    _scheduleReload() {
        if (this._reloadTimerId)
            GLib.Source.remove(this._reloadTimerId);
        this._reloadTimerId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 160, () => {
            this._reloadTimerId = 0;
            this.refresh();
            return GLib.SOURCE_REMOVE;
        });
    }

    refresh() {
        this._style = this._readStyle();
        this._seeds = this._readSeeds();
        this._transition = this._readTransition();
        this._syncSelectionStyles();
    }

    setVisible(visible) {
        if (visible)
            this.refresh();
    }

    applyPalette(palette) {
        this._palette = palette;
        this._seeds = this._readSeeds();
        const cardBg = hexToRgbaCss(palette.card, palette.light ? 0.88 : 0.82);
        const border = hexToRgbaCss(palette.fg, palette.light ? 0.10 : 0.08);
        for (const card of this._cards)
            card.set_style(`background-color: ${cardBg}; border: 1px solid ${border};`);

        for (const ic of [this._colorHeaderIcon, this._themeHeaderIcon, this._appHeaderIcon])
            ic.set_style(`color: ${palette.accent};`);

        const actionBg = hexToRgbaCss(palette.cardAlt, palette.light ? 0.85 : 0.72);
        for (const btn of [this._shuffleBtn, this._tweaksBtn])
            btn.set_style(`background-color: ${actionBg}; border: 1px solid ${border}; color: ${palette.fg};`);

        this._syncSelectionStyles();
    }

    _syncSelectionStyles() {
        const pal = this._palette;
        const activeBg = pal.accent;
        const activeFg = contrastOnHex(pal.accent);
        const idleBg = hexToRgbaCss(pal.cardAlt, pal.light ? 0.75 : 0.65);
        const idleFg = pal.muted;
        const border = hexToRgbaCss(pal.fg, pal.light ? 0.10 : 0.08);

        const selectedSeed = this._style.seed_index ?? this._seeds.selected ?? 0;
        const activeSwatch = this._seeds.swatches[selectedSeed] || this._seeds.swatches[0];
        if (this._colorBadge && activeSwatch)
            this._colorBadge.text = `${activeSwatch.label} · ${activeSwatch.hex.toUpperCase()}`;

        for (const item of this._swatchBtns) {
            const sw = this._seeds.swatches[item.index] || {
                hex: SEED_FALLBACKS[item.index],
                label: SEED_LABELS[item.index],
            };
            const active = item.index === selectedSeed;
            item.nameLbl.text = sw.label;
            item.hexLbl.text = sw.hex.toUpperCase();
            item.dot.set_style(
                `background-color: ${sw.hex}; ` +
                `border: 2px solid ${active ? pal.fg : hexToRgbaCss(pal.fg, 0.18)};`
            );
            item.check.visible = active;
            item.check.set_style(`color: ${contrastOnHex(sw.hex)};`);
            item.btn.set_style(active
                ? `background-color: ${hexToRgbaCss(sw.hex, pal.light ? 0.22 : 0.18)}; ` +
                  `border: 1.5px solid ${hexToRgbaCss(sw.hex, 0.85)};`
                : `background-color: ${idleBg}; border: 1px solid ${border};`);
            item.nameLbl.set_style(`color: ${active ? pal.fg : pal.muted}; font-weight: ${active ? '700' : '600'};`);
            item.hexLbl.set_style(`color: ${pal.muted};`);
        }

        const styleGroup = (map, activeId) => {
            for (const [id, btn] of map) {
                const active = id === activeId;
                btn.set_style(active
                    ? `background-color: ${activeBg}; color: ${activeFg}; font-weight: 700;`
                    : `background-color: ${idleBg}; color: ${idleFg};`);
            }
        };

        styleGroup(this._intensityBtns, this._style.intensity);
        styleGroup(this._transitionBtns, this._transition);
        styleGroup(this._polarityBtns, this._style.polarity);
        styleGroup(this._panelBtns, this._style.panel);
    }

    destroy() {
        if (this._reloadTimerId) {
            GLib.Source.remove(this._reloadTimerId);
            this._reloadTimerId = 0;
        }
        if (this._styleMonitor) {
            if (this._styleMonitorId)
                this._styleMonitor.disconnect(this._styleMonitorId);
            this._styleMonitor.cancel();
            this._styleMonitor = null;
        }
        if (this._carousel && this._carouselSigId) {
            this._carousel.disconnect(this._carouselSigId);
            this._carouselSigId = 0;
        }
        this._carousel = null;
        this._iface = null;
        this.actor.destroy();
    }
}
