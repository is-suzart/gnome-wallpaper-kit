import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Pango from 'gi://Pango';
import Shell from 'gi://Shell';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as ModalDialog from 'resource:///org/gnome/shell/ui/modalDialog.js';
import {
    DEFAULT_RECENT_EMOJIS,
    DEFAULT_RECENT_KAOMOJIS,
    KAOMOJI_CATEGORIES,
    matchesQuery,
    normalize,
} from './catalog.js';
import {animateOnHover} from './gif-hover.js';
import {formatBytes, textItem} from './storage.js';

const TARGET = St.ClipboardType.CLIPBOARD;
const EMOJI_PAGE_SIZE = 64;
const KAOMOJI_PAGE_SIZE = 36;
const GIF_PAGE_SIZE = 12;

const TABS = [
    {id: 'history', label: 'Histórico', icon: 'edit-paste-symbolic'},
    {id: 'emoji', label: 'Emojis', icon: 'face-smile-symbolic'},
    {id: 'kaomoji', label: 'Kaomojis', glyph: '( )'},
    {id: 'gif', label: 'GIFs', icon: 'video-x-generic-symbolic'},
];

const SEARCH_HINTS = {
    history: 'Buscar no histórico…',
    emoji: 'Buscar emojis…',
    kaomoji: 'Buscar kaomojis…',
    gif: 'Buscar GIFs no Klipy…',
};

function makeThumbnail(pixbuf, maxW = 112, maxH = 66) {
    const w = pixbuf.get_width();
    const h = pixbuf.get_height();
    const content = St.ImageContent.new_with_preferred_size(w, h);
    content.set_data(
        global.stage.get_context().get_backend().get_cogl_context(),
        pixbuf.get_pixels(),
        pixbuf.get_has_alpha() ? Cogl.PixelFormat.RGBA_8888 : Cogl.PixelFormat.RGB_888,
        w,
        h,
        pixbuf.get_rowstride()
    );
    const frame = new St.Bin({
        style_class: 'nd-thumb-frame',
        width: maxW,
        height: maxH,
        x_align: Clutter.ActorAlign.CENTER,
        y_align: Clutter.ActorAlign.CENTER,
    });
    frame.set_child(new St.Widget({
        content,
        width: maxW - 4,
        height: maxH - 4,
        content_gravity: Clutter.ContentGravity.RESIZE_ASPECT,
    }));
    return frame;
}

function makeIconButton(iconName, accessibleName, callback, styleClass = '') {
    const btn = new St.Button({
        child: new St.Icon({icon_name: iconName, style_class: 'nd-btn-icon'}),
        accessible_name: accessibleName,
        can_focus: true,
        style_class: `nd-icon-btn ${styleClass}`.trim(),
    });
    btn.connect('clicked', callback);
    return btn;
}

function makeHomogeneousGrid(colSpacing = 6, rowSpacing = 6) {
    const layout = new Clutter.GridLayout({
        column_homogeneous: true,
        column_spacing: colSpacing,
        row_spacing: rowSpacing,
    });
    const grid = new St.Widget({layout_manager: layout, x_expand: true});
    return {grid, layout};
}

function formatTextPreview(text) {
    const lines = text.replace(/\r\n/g, '\n').split('\n').map(l => l.trim()).filter(Boolean);
    if (!lines.length) return text.trim().slice(0, 180);
    const joined = lines.slice(0, 3).join('\n');
    return joined.length > 180 ? `${joined.slice(0, 179)}…` : joined;
}

export const ClipboardDialog = GObject.registerClass(class ClipboardDialog extends ModalDialog.ModalDialog {
    _init({store, catalogs, klipy, settings, clip, extensionDir, openPreferences}) {
        super._init({
            styleClass: 'nd-dialog',
            destroyOnClose: false,
            shouldFadeIn: false,
            shouldFadeOut: false,
        });
        this.store = store;
        this.catalogs = catalogs;
        this.klipy = klipy;
        this.settings = settings;
        this.clip = clip;
        this.extensionDir = extensionDir;
        this.openPreferences = openPreferences;

        this.isOpen = false;
        this.tab = 'history';
        this.historyFilter = 'all';
        this.kaomojiCategory = 'all';
        this.page = 0;
        this.gifs = [];
        this.gifRequest = null;
        this.gifDebounceId = 0;
        this.feedback = '';
        this.suppressSearch = false;

        this._build();
        this._setupAppearance();
        this._unsubscribe = this.store.subscribe(() => {
            if (this.isOpen) {
                this._syncHeaderState();
                if (this.tab === 'history') this.render();
            }
        });

        this.connect('closed', () => {
            this.isOpen = false;
            this.cancelMedia();
            if (this.tab === 'gif') this.rows.destroy_all_children();
        });

        this.connect('destroy', () => {
            this.cancelMedia();
            this._unsubscribe?.();
            this._unsubscribe = null;
            this.popModal();
        });
    }

    _setupAppearance() {
        const surface = this.contentLayout.get_parent();
        const themeSample = new St.BoxLayout({style_class: 'modal-dialog', visible: false});
        this.dialogLayout.add_child(themeSample);

        this._lightbox.destroy();
        this._lightbox = null;

        // The blur samples the stage behind the panel, so it must paint directly.
        surface.set_offscreen_redirect(Clutter.OffscreenRedirect.AUTOMATIC_FOR_OPACITY);
        const blur = new Shell.BlurEffect({
            mode: Shell.BlurMode.BACKGROUND,
            radius: 36,
        });
        surface.add_effect_with_name('nd-glass', blur);

        const stSettings = St.Settings.get();
        const themeContext = St.ThemeContext.get_for_stage(global.stage);
        const sync = () => {
            const node = themeSample.get_theme_node();
            const bg = node.get_background_color();
            const fg = node.get_foreground_color();
            const light = bg.alpha > 0
                ? bg.red * 0.2126 + bg.green * 0.7152 + bg.blue * 0.0722 > 128
                : fg.red * 0.2126 + fg.green * 0.7152 + fg.blue * 0.0722 < 128;
            const [red, green, blue] = bg.alpha > 0
                ? [bg.red, bg.green, bg.blue]
                : light ? [250, 250, 251] : [37, 37, 41];
            const glass = !stSettings.high_contrast;
            const opacity = glass ? (light ? 0.82 : 0.74) : 1;
            surface.set_style(`background-color: rgba(${red}, ${green}, ${blue}, ${opacity});`);
            if (light) surface.add_style_class_name('nd-light');
            else surface.remove_style_class_name('nd-light');
            blur.brightness = light ? 1 : 0.86;
            blur.enabled = glass;
        };
        // Refresh after St invalidates theme nodes, including when User Themes reloads.
        themeContext.connectObject('changed', sync, GObject.ConnectFlags.AFTER, this);
        stSettings.connectObject('notify::high-contrast', sync, this);
        sync();
    }

    _build() {
        this.buttonLayout.hide();

        const root = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            style_class: 'nd-root',
            x_expand: true,
        });
        this.contentLayout.add_child(root);

        // Row 1: Search bar + Pause + Settings + Close
        const topBar = new St.BoxLayout({style_class: 'nd-topbar', x_expand: true});
        this.search = new St.Entry({
            hint_text: SEARCH_HINTS.history,
            can_focus: true,
            x_expand: true,
            style_class: 'nd-search',
        });
        this.search.set_primary_icon(new St.Icon({
            icon_name: 'edit-find-symbolic',
            style_class: 'nd-search-icon',
        }));
        this.search.clutter_text.connect('text-changed', () => {
            if (this.suppressSearch) return;
            this.page = 0;
            this.feedback = '';
            if (this.tab === 'gif') {
                this._scheduleGifSearch();
            } else {
                this.render();
            }
        });
        this.search.clutter_text.connect('activate', () => {
            if (this.tab === 'gif') {
                this.searchGifs();
            } else if (this.tab === 'history') {
                const first = this._filteredHistory()[0];
                if (first) this.copyItem(first);
            }
        });
        topBar.add_child(this.search);

        this.pauseBtn = makeIconButton(
            'media-playback-pause-symbolic',
            'Pausar captura',
            () => {
                this.store.setPaused(!this.store.paused);
                this._syncHeaderState();
                this._updateStatus();
            },
            'nd-top-btn'
        );
        topBar.add_child(this.pauseBtn);

        const prefsBtn = makeIconButton(
            'emblem-system-symbolic',
            'Preferências',
            () => {
                this.close();
                this.openPreferences();
            },
            'nd-top-btn'
        );
        topBar.add_child(prefsBtn);

        const closeBtn = makeIconButton(
            'window-close-symbolic',
            'Fechar',
            () => this.close(),
            'nd-top-btn'
        );
        topBar.add_child(closeBtn);
        root.add_child(topBar);

        // Row 2: Segmented Tab Bar
        const tabWrap = new St.Bin({style_class: 'nd-tabbar', x_expand: true});
        const {grid: tabGrid, layout: tabLayout} = makeHomogeneousGrid(4, 0);
        tabWrap.set_child(tabGrid);
        this.tabButtons = new Map();
        TABS.forEach((def, index) => {
            const inner = new St.BoxLayout({
                style_class: 'nd-tab-inner',
                x_align: Clutter.ActorAlign.CENTER,
                y_align: Clutter.ActorAlign.CENTER,
            });
            if (def.icon) {
                inner.add_child(new St.Icon({icon_name: def.icon, style_class: 'nd-tab-icon'}));
            } else {
                inner.add_child(new St.Label({
                    text: def.glyph,
                    style_class: 'nd-tab-glyph',
                    y_align: Clutter.ActorAlign.CENTER,
                }));
            }
            inner.add_child(new St.Label({
                text: def.label,
                style_class: 'nd-tab-label',
                y_align: Clutter.ActorAlign.CENTER,
            }));
            const btn = new St.Button({
                child: inner,
                accessible_name: def.label,
                can_focus: true,
                x_expand: true,
                style_class: 'nd-tab',
            });
            btn.connect('clicked', () => this.selectTab(def.id));
            tabLayout.attach(btn, index, 0, 1, 1);
            this.tabButtons.set(def.id, btn);
        });
        root.add_child(tabWrap);

        // Row 3: Section sub-header (used on Histórico tab)
        this.sectionBar = new St.BoxLayout({style_class: 'nd-section-bar', x_expand: true});
        this.sectionTitle = new St.Label({
            text: 'Área de transferência',
            style_class: 'nd-section-title',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this.sectionBar.add_child(this.sectionTitle);

        this.filterBox = new St.BoxLayout({style_class: 'nd-filter-pills', y_align: Clutter.ActorAlign.CENTER});
        this.filterAllBtn = new St.Button({
            label: 'Tudo',
            can_focus: true,
            style_class: 'nd-mini-pill',
        });
        this.filterAllBtn.connect('clicked', () => {
            this.historyFilter = 'all';
            this.render();
        });
        this.filterPinnedBtn = new St.Button({
            label: 'Fixados',
            can_focus: true,
            style_class: 'nd-mini-pill',
        });
        this.filterPinnedBtn.connect('clicked', () => {
            this.historyFilter = 'pinned';
            this.render();
        });
        this.filterBox.add_child(this.filterAllBtn);
        this.filterBox.add_child(this.filterPinnedBtn);
        this.sectionBar.add_child(this.filterBox);

        this.sectionBar.add_child(new St.Widget({x_expand: true}));

        this.clearBtn = new St.Button({
            label: 'Limpar tudo',
            can_focus: true,
            style_class: 'nd-clear-btn',
        });
        this.clearBtn.connect('clicked', () => {
            this.store.clearHistory();
            this.feedback = 'Histórico limpo';
            this.render();
        });
        this.sectionBar.add_child(this.clearBtn);
        root.add_child(this.sectionBar);

        // Row 3b: GIF copy mode sub-header (used on GIFs tab)
        this.gifBar = new St.BoxLayout({style_class: 'nd-section-bar', x_expand: true});
        this.gifBar.add_child(new St.Label({
            text: 'Copiar GIF como',
            style_class: 'nd-section-title',
            y_align: Clutter.ActorAlign.CENTER,
        }));
        this.gifBar.add_child(new St.Widget({x_expand: true}));
        const gifModeBox = new St.BoxLayout({style_class: 'nd-filter-pills', y_align: Clutter.ActorAlign.CENTER});
        this.gifModeFileBtn = new St.Button({
            label: 'Arquivo (.gif)',
            can_focus: true,
            style_class: 'nd-mini-pill',
        });
        this.gifModeFileBtn.connect('clicked', () => {
            this.settings.set_string('gif-copy-mode', 'file');
            this._syncGifMode();
        });
        this.gifModeLinkBtn = new St.Button({
            label: 'Link',
            can_focus: true,
            style_class: 'nd-mini-pill',
        });
        this.gifModeLinkBtn.connect('clicked', () => {
            this.settings.set_string('gif-copy-mode', 'link');
            this._syncGifMode();
        });
        gifModeBox.add_child(this.gifModeFileBtn);
        gifModeBox.add_child(this.gifModeLinkBtn);
        this.gifBar.add_child(gifModeBox);
        root.add_child(this.gifBar);

        // Row 4: Scrollable content area
        this.scroll = new St.ScrollView({
            style_class: 'nd-scroll',
            overlay_scrollbars: true,
            hscrollbar_policy: St.PolicyType.NEVER,
            vscrollbar_policy: St.PolicyType.AUTOMATIC,
            x_expand: true,
        });
        this.rows = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            style_class: 'nd-rows',
            x_expand: true,
        });
        this.scroll.set_child(this.rows);
        root.add_child(this.scroll);

        // Row 5: Kaomoji bottom category pill bar (Windows 11 style)
        this.categoryBar = new St.BoxLayout({style_class: 'nd-catbar', x_expand: true});
        this.categoryButtons = new Map();
        for (const [id, label] of KAOMOJI_CATEGORIES) {
            const btn = new St.Button({
                label,
                can_focus: true,
                x_expand: true,
                style_class: 'nd-cat-pill',
            });
            btn.connect('clicked', () => {
                this.kaomojiCategory = id;
                this.page = 0;
                this.scroll.vadjustment.value = 0;
                this.render();
            });
            this.categoryBar.add_child(btn);
            this.categoryButtons.set(id, btn);
        }
        root.add_child(this.categoryBar);

        // Row 6: Footer status + pagination
        const footer = new St.BoxLayout({style_class: 'nd-footer', x_expand: true});
        this.statusLabel = new St.Label({
            text: '',
            style_class: 'nd-status',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this.statusLabel.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        footer.add_child(this.statusLabel);

        this.pagination = new St.BoxLayout({style_class: 'nd-pagination', y_align: Clutter.ActorAlign.CENTER});
        footer.add_child(this.pagination);

        this.shortcutHint = new St.Label({
            text: 'Super+V · Esc',
            style_class: 'nd-hint',
            y_align: Clutter.ActorAlign.CENTER,
        });
        footer.add_child(this.shortcutHint);
        root.add_child(footer);

        // Keyboard controller (Escape closes, Ctrl+1..4 switches tabs)
        const keys = new Clutter.KeyController();
        keys.connect('key-press', () => {
            const [, key, , state] = keys.get_key();
            if (key === Clutter.KEY_Escape) {
                this.close();
                return Clutter.EVENT_STOP;
            }
            if (state & Clutter.ModifierType.CONTROL_MASK) {
                const map = {
                    [Clutter.KEY_1]: 'history',
                    [Clutter.KEY_2]: 'emoji',
                    [Clutter.KEY_3]: 'kaomoji',
                    [Clutter.KEY_4]: 'gif',
                };
                if (map[key]) {
                    this.selectTab(map[key]);
                    return Clutter.EVENT_STOP;
                }
            }
            return Clutter.EVENT_PROPAGATE;
        });
        this.dialogLayout.add_action_full('nd-keys', Clutter.EventPhase.CAPTURE, keys);

        // Click outside modal card closes cleanly (same GNOME 51 pattern as wallpaper carousel)
        const outside = new Clutter.ClickGesture();
        outside.connect('may-recognize', () => {
            const {x, y} = outside.get_coords_abs();
            const box = this.contentLayout.get_parent();
            const [bx, by] = box.get_transformed_position();
            const [bw, bh] = box.get_transformed_size();
            return x < bx || x > bx + bw || y < by || y > by + bh;
        });
        outside.connect('recognize', () => this.close());
        this.add_action_full('nd-outside', Clutter.EventPhase.CAPTURE, outside);

        this._syncHeaderState();
    }

    toggle() {
        if (this.isOpen) this.close();
        else this.openDialog();
    }

    openDialog() {
        if (this.isOpen) return true;
        const monitor = Main.layoutManager.currentMonitor ?? Main.layoutManager.primaryMonitor;
        if (monitor) {
            const scrollH = Math.max(240, Math.min(372, monitor.height - 290));
            this.scroll.set_style(`height: ${scrollH}px;`);
        }
        this.cancelMedia();
        this.tab = 'history';
        this.historyFilter = 'all';
        this.page = 0;
        this.gifs = [];
        this.feedback = '';
        this.search.hint_text = SEARCH_HINTS.history;
        this.suppressSearch = true;
        this.search.set_text('');
        this.suppressSearch = false;
        this.scroll.vadjustment.value = 0;
        this._syncHeaderState();
        this.initialKeyFocus = this.search;
        if (!super.open()) return false;
        this.isOpen = true;
        this.render();
        this.search.grab_key_focus();
        return true;
    }

    close() {
        if (!this.isOpen) return;
        this.isOpen = false;
        this.cancelMedia();
        super.close();
    }

    selectTab(tabId) {
        this.cancelMedia();
        this.tab = tabId;
        this.page = 0;
        this.feedback = '';
        this.gifs = [];
        this.search.hint_text = SEARCH_HINTS[tabId] ?? 'Buscar…';
        this.suppressSearch = true;
        this.search.set_text('');
        this.suppressSearch = false;
        this.scroll.vadjustment.value = 0;
        this.render();
        if (this.isOpen) {
            this.search.grab_key_focus();
            if (tabId === 'gif') this.searchGifs();
        }
    }

    _syncHeaderState() {
        const paused = this.store.paused;
        this.pauseBtn.accessible_name = paused ? 'Retomar captura' : 'Pausar captura';
        this.pauseBtn.child.icon_name = paused
            ? 'media-playback-start-symbolic'
            : 'media-playback-pause-symbolic';
        if (paused) this.pauseBtn.add_style_class_name('nd-paused-btn');
        else this.pauseBtn.remove_style_class_name('nd-paused-btn');
    }

    _filteredHistory() {
        const query = this.search.get_text().trim();
        const match = item => matchesQuery(item.title, query);
        const pins = this.store.pins.filter(match);
        const recent = this.store.history.filter(match);
        if (this.historyFilter === 'pinned') return pins;
        return [...pins, ...recent];
    }

    render() {
        for (const [id, btn] of this.tabButtons) {
            if (id === this.tab) btn.add_style_pseudo_class('checked');
            else btn.remove_style_pseudo_class('checked');
        }

        this.sectionBar.visible = this.tab === 'history';
        this.gifBar.visible = this.tab === 'gif';
        if (this.tab === 'gif') this._syncGifMode();
        this.categoryBar.visible = this.tab === 'kaomoji';
        this.rows.destroy_all_children();
        this.pagination.destroy_all_children();
        this.pagination.hide();
        this.shortcutHint.visible = true;

        if (this.tab === 'history') this._renderHistory();
        else if (this.tab === 'emoji') this._renderEmojis();
        else if (this.tab === 'kaomoji') this._renderKaomojis();
        else if (this.tab === 'gif') this._renderGifs();
    }

    _renderHistory() {
        const hasPins = this.store.pins.length > 0;
        if (!hasPins && this.historyFilter === 'pinned') this.historyFilter = 'all';

        this.filterBox.visible = hasPins;
        this.filterPinnedBtn.label = `Fixados (${this.store.pins.length})`;
        if (this.historyFilter === 'all') {
            this.filterAllBtn.add_style_pseudo_class('checked');
            this.filterPinnedBtn.remove_style_pseudo_class('checked');
        } else {
            this.filterAllBtn.remove_style_pseudo_class('checked');
            this.filterPinnedBtn.add_style_pseudo_class('checked');
        }
        this.clearBtn.visible = this.store.history.length > 0 && this.historyFilter === 'all';

        const query = this.search.get_text().trim();
        const match = item => matchesQuery(item.title, query);
        const pins = this.store.pins.filter(match);
        const recent = this.historyFilter === 'pinned' ? [] : this.store.history.filter(match);
        const total = pins.length + recent.length;

        if (!total) {
            this._addEmptyState(
                'edit-paste-symbolic',
                query ? 'Nenhum item encontrado' : 'Sua área de transferência está vazia',
                query
                    ? 'Tente outro termo de busca.'
                    : 'Copie textos ou imagens em qualquer app para acessá-los aqui.'
            );
            this._updateStatus(0);
            return;
        }

        if (pins.length) {
            if (recent.length || this.historyFilter === 'all')
                this._addGroupLabel('Fixados');
            for (const item of pins)
                this.rows.add_child(this._createHistoryCard(item, true));
        }

        if (recent.length) {
            if (pins.length)
                this._addGroupLabel('Recentes');
            for (const item of recent)
                this.rows.add_child(this._createHistoryCard(item, false));
        }

        this._updateStatus(total);
    }

    _createHistoryCard(item, pinned) {
        const card = new St.BoxLayout({
            style_class: pinned ? 'nd-card nd-card-pinned' : 'nd-card',
            x_expand: true,
        });

        const mainBtn = new St.Button({
            style_class: 'nd-card-main',
            can_focus: true,
            x_expand: true,
            accessible_name: `Copiar ${item.title.slice(0, 80)}`,
        });
        mainBtn.connect('clicked', () => this.copyItem(item));

        if (item.kind === 'image') {
            const box = new St.BoxLayout({style_class: 'nd-card-image-body', x_expand: true});
            box.add_child(makeThumbnail(item.thumb));
            const info = new St.BoxLayout({
                orientation: Clutter.Orientation.VERTICAL,
                style_class: 'nd-card-image-meta',
                x_expand: true,
                y_align: Clutter.ActorAlign.CENTER,
            });
            const title = new St.Label({text: item.title, style_class: 'nd-card-title'});
            title.clutter_text.ellipsize = Pango.EllipsizeMode.END;
            info.add_child(title);
            const parts = [];
            if (item.width && item.height) parts.push(`${item.width} × ${item.height}`);
            if (item.size) parts.push(formatBytes(item.size));
            if (parts.length) {
                info.add_child(new St.Label({
                    text: parts.join('  ·  '),
                    style_class: 'nd-card-sub',
                }));
            }
            box.add_child(info);
            mainBtn.set_child(box);
        } else {
            const label = new St.Label({
                text: formatTextPreview(item.text),
                style_class: 'nd-card-text',
                x_expand: true,
                x_align: Clutter.ActorAlign.START,
                y_align: Clutter.ActorAlign.CENTER,
            });
            label.clutter_text.line_wrap = true;
            label.clutter_text.line_wrap_mode = Pango.WrapMode.WORD_CHAR;
            label.clutter_text.ellipsize = Pango.EllipsizeMode.END;
            mainBtn.set_child(label);
        }

        card.add_child(mainBtn);

        const actions = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            style_class: 'nd-card-actions',
            y_align: Clutter.ActorAlign.CENTER,
        });
        const pinBtn = makeIconButton(
            'view-pin-symbolic',
            pinned ? 'Desafixar' : 'Fixar',
            () => {
                const res = this.store.togglePin(item);
                if (!res.ok) this.feedback = res.message;
                else this.feedback = '';
                this.render();
                this.search.grab_key_focus();
            },
            pinned ? 'nd-card-action nd-pin-active' : 'nd-card-action'
        );
        const delBtn = makeIconButton(
            'user-trash-symbolic',
            'Remover item',
            () => {
                this.store.remove(item);
                this.feedback = '';
                this.render();
                this.search.grab_key_focus();
            },
            'nd-card-action nd-delete-btn'
        );
        actions.add_child(pinBtn);
        actions.add_child(delBtn);
        card.add_child(actions);

        return card;
    }

    _renderEmojis() {
        const query = normalize(this.search.get_text().trim());
        const all = this.catalogs.getEmojis();
        const terms = query ? query.split(/\s+/) : [];
        const items = query
            ? all.filter(e => terms.every(t => e.search.includes(t)))
            : all;

        if (!query) {
            const recents = this.store.getRecent('recent-emojis', DEFAULT_RECENT_EMOJIS).slice(0, 8);
            this._addGroupLabel('Mais usados');
            const {grid: rGrid, layout: rLayout} = makeHomogeneousGrid(4, 4);
            recents.forEach((value, idx) => {
                const btn = new St.Button({
                    label: value,
                    accessible_name: `Copiar emoji ${value}`,
                    can_focus: true,
                    x_expand: true,
                    style_class: 'nd-emoji-tile',
                });
                btn.connect('clicked', () => this.copyEmoji(value));
                rLayout.attach(btn, idx % 8, Math.floor(idx / 8), 1, 1);
            });
            this.rows.add_child(rGrid);
            this._addGroupLabel('Todos os emojis');
        }

        if (!items.length) {
            this._addEmptyState('face-smile-symbolic', 'Nenhum emoji encontrado', 'Tente outro termo em português ou inglês.');
            this._updateStatus(0);
            return;
        }

        const totalPages = Math.max(1, Math.ceil(items.length / EMOJI_PAGE_SIZE));
        this.page = Math.min(this.page, totalPages - 1);
        const slice = items.slice(this.page * EMOJI_PAGE_SIZE, (this.page + 1) * EMOJI_PAGE_SIZE);

        const {grid, layout} = makeHomogeneousGrid(4, 4);
        slice.forEach((entry, idx) => {
            const btn = new St.Button({
                label: entry.value,
                accessible_name: `Copiar ${entry.title}`,
                can_focus: true,
                x_expand: true,
                style_class: 'nd-emoji-tile',
            });
            btn.connect('clicked', () => this.copyEmoji(entry.value));
            layout.attach(btn, idx % 8, Math.floor(idx / 8), 1, 1);
        });
        this.rows.add_child(grid);

        this._renderPagination(totalPages);
        this.statusLabel.text = `${items.length} emojis`;
    }

    _renderKaomojis() {
        for (const [id, btn] of this.categoryButtons) {
            if (id === this.kaomojiCategory) btn.add_style_pseudo_class('checked');
            else btn.remove_style_pseudo_class('checked');
        }

        const query = normalize(this.search.get_text().trim());
        const terms = query ? query.split(/\s+/) : [];
        const all = this.catalogs.getKaomojis();
        const items = all.filter(k =>
            (this.kaomojiCategory === 'all' || k.moods.has(this.kaomojiCategory)) &&
            (!terms.length || terms.every(t => k.search.includes(t)))
        );

        if (!query && this.kaomojiCategory === 'all' && this.page === 0) {
            const recents = this.store.getRecent('recent-kaomojis', DEFAULT_RECENT_KAOMOJIS).slice(0, 6);
            this._addGroupLabel('Mais usados');
            const {grid: rGrid, layout: rLayout} = makeHomogeneousGrid(6, 6);
            recents.forEach((value, idx) => {
                rLayout.attach(this._createKaomojiTile(value), idx % 3, Math.floor(idx / 3), 1, 1);
            });
            this.rows.add_child(rGrid);
            this._addGroupLabel('Explorar');
        } else if (!query) {
            const catLabel = KAOMOJI_CATEGORIES.find(([id]) => id === this.kaomojiCategory)?.[1] ?? 'Kaomojis';
            this._addGroupLabel(catLabel);
        }

        if (!items.length) {
            this._addEmptyState('emote-love-symbolic', 'Nenhum kaomoji encontrado', 'Experimente outra categoria ou termo.');
            this._updateStatus(0);
            return;
        }

        const totalPages = Math.max(1, Math.ceil(items.length / KAOMOJI_PAGE_SIZE));
        this.page = Math.min(this.page, totalPages - 1);
        const slice = items.slice(this.page * KAOMOJI_PAGE_SIZE, (this.page + 1) * KAOMOJI_PAGE_SIZE);

        const {grid, layout} = makeHomogeneousGrid(6, 6);
        slice.forEach((entry, idx) => {
            layout.attach(this._createKaomojiTile(entry.value), idx % 3, Math.floor(idx / 3), 1, 1);
        });
        this.rows.add_child(grid);

        this._renderPagination(totalPages);
        this.statusLabel.text = `${items.length} kaomojis`;
    }

    _createKaomojiTile(value) {
        const display = value.replace(/\n/g, ' ');
        const label = new St.Label({
            text: display,
            style_class: 'nd-kaomoji-label',
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
        });
        label.clutter_text.single_line_mode = true;
        label.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        const btn = new St.Button({
            child: label,
            accessible_name: `Copiar kaomoji ${display}`,
            can_focus: true,
            x_expand: true,
            style_class: 'nd-kaomoji-tile',
        });
        btn.connect('clicked', () => this.copyKaomoji(value));
        return btn;
    }

    _renderGifs() {
        const key = this.settings.get_string('klipy-key').trim();
        if (!key) {
            this._addEmptyState(
                'video-x-generic-symbolic',
                'Configure a chave do Klipy',
                'Adicione sua chave de API do Klipy nas preferências para buscar GIFs.',
                {
                    label: 'Abrir preferências',
                    callback: () => {
                        this.close();
                        this.openPreferences();
                    },
                }
            );
            this.statusLabel.text = 'Chave do Klipy não configurada';
            return;
        }

        if (!this.gifs.length) {
            this._addEmptyState(
                'video-x-generic-symbolic',
                this.feedback || 'GIFs do Klipy',
                'Digite um termo acima para pesquisar ou navegue pelos destaques.'
            );
            this.statusLabel.text = this.feedback || 'GIFs · Klipy';
            return;
        }

        const totalPages = Math.max(1, Math.ceil(this.gifs.length / GIF_PAGE_SIZE));
        this.page = Math.min(this.page, totalPages - 1);
        const slice = this.gifs.slice(this.page * GIF_PAGE_SIZE, (this.page + 1) * GIF_PAGE_SIZE);

        const {grid, layout} = makeHomogeneousGrid(8, 8);
        slice.forEach((gif, idx) => {
            const tile = new St.Button({
                accessible_name: `Copiar GIF: ${gif.title}`,
                can_focus: true,
                x_expand: true,
                style_class: 'nd-gif-tile',
            });
            tile.connect('clicked', () => this.copyGif(gif));

            const preview = new St.Widget({
                width: 130,
                height: 92,
                layout_manager: new Clutter.BinLayout(),
                x_align: Clutter.ActorAlign.CENTER,
                y_align: Clutter.ActorAlign.CENTER,
            });
            const placeholder = new St.Label({
                text: gif.title.slice(0, 20),
                style_class: 'nd-gif-placeholder',
                x_align: Clutter.ActorAlign.CENTER,
                y_align: Clutter.ActorAlign.CENTER,
            });
            placeholder.clutter_text.ellipsize = Pango.EllipsizeMode.END;
            preview.add_child(placeholder);
            tile.set_child(preview);
            if (gif.animation)
                animateOnHover(tile, preview, placeholder, c => this.klipy.animation(gif.animation, c));

            layout.attach(tile, idx % 3, Math.floor(idx / 3), 1, 1);
        });
        this.rows.add_child(grid);

        this._renderPagination(totalPages);
        this.statusLabel.text = this.feedback || `${this.gifs.length} GIFs · Klipy`;
    }

    _addGroupLabel(text) {
        this.rows.add_child(new St.Label({text, style_class: 'nd-group-label'}));
    }

    _addEmptyState(iconName, title, subtitle, action = null) {
        const box = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            style_class: 'nd-empty-box',
            x_expand: true,
            y_expand: true,
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
        });
        box.add_child(new St.Icon({icon_name: iconName, style_class: 'nd-empty-icon'}));
        box.add_child(new St.Label({
            text: title,
            style_class: 'nd-empty-title',
            x_align: Clutter.ActorAlign.CENTER,
        }));
        if (subtitle) {
            const sub = new St.Label({
                text: subtitle,
                style_class: 'nd-empty-sub',
                x_align: Clutter.ActorAlign.CENTER,
            });
            sub.clutter_text.line_wrap = true;
            box.add_child(sub);
        }
        if (action) {
            const btn = new St.Button({
                label: action.label,
                can_focus: true,
                style_class: 'nd-accent-btn',
                x_align: Clutter.ActorAlign.CENTER,
            });
            btn.connect('clicked', action.callback);
            box.add_child(btn);
        }
        this.rows.add_child(box);
    }

    _renderPagination(totalPages) {
        if (totalPages <= 1) return;
        this.shortcutHint.visible = false;
        const go = delta => {
            this.page = Math.max(0, Math.min(totalPages - 1, this.page + delta));
            this.scroll.vadjustment.value = 0;
            this.render();
            this.search.grab_key_focus();
        };
        const prev = makeIconButton('go-previous-symbolic', 'Página anterior', () => go(-1), 'nd-page-btn');
        prev.reactive = this.page > 0;
        prev.opacity = this.page > 0 ? 255 : 90;
        const counter = new St.Label({
            text: `${this.page + 1} / ${totalPages}`,
            style_class: 'nd-page-counter',
            y_align: Clutter.ActorAlign.CENTER,
        });
        const next = makeIconButton('go-next-symbolic', 'Próxima página', () => go(1), 'nd-page-btn');
        next.reactive = this.page + 1 < totalPages;
        next.opacity = this.page + 1 < totalPages ? 255 : 90;

        this.pagination.add_child(prev);
        this.pagination.add_child(counter);
        this.pagination.add_child(next);
        this.pagination.show();
    }

    _updateStatus(count = null) {
        if (this.feedback) {
            this.statusLabel.text = this.feedback;
        } else if (this.store.paused) {
            this.statusLabel.text = 'Captura pausada';
        } else if (count !== null) {
            this.statusLabel.text = `${count} ${count === 1 ? 'item' : 'itens'}`;
        }
    }

    _syncGifMode() {
        const mode = this.settings.get_string('gif-copy-mode') === 'link' ? 'link' : 'file';
        if (mode === 'link') {
            this.gifModeLinkBtn.add_style_pseudo_class('checked');
            this.gifModeFileBtn.remove_style_pseudo_class('checked');
        } else {
            this.gifModeLinkBtn.remove_style_pseudo_class('checked');
            this.gifModeFileBtn.add_style_pseudo_class('checked');
        }
    }

    async copyGifBytes(bytes, title, cancellable = null) {
        this.store.pendingGifTitle = title || 'GIF';
        const res = await this.store.serveGifClipboard(this.extensionDir, bytes, title, cancellable);
        if (res.ok) return {multiMime: true, file: res.file};
        const uriBytes = new GLib.Bytes(new TextEncoder().encode(`${res.file.get_uri()}\r\n`));
        this.clip.set_content(TARGET, 'text/uri-list', uriBytes);
        return {multiMime: false, file: res.file, uriBytes};
    }

    copyItem(item) {
        if (item.bytes && item.mime === 'image/gif') {
            this.copyGifBytes(item.bytes, item.title).finally(() => this.close());
            return;
        }
        if (item.bytes) this.clip.set_content(TARGET, item.mime, item.bytes);
        else this.clip.set_text(TARGET, item.text);
        this.close();
    }

    copyEmoji(value) {
        this.store.recordRecent('recent-emojis', value, 8);
        this.copyItem(textItem(value));
    }

    copyKaomoji(value) {
        this.store.recordRecent('recent-kaomojis', value, 6);
        this.copyItem(textItem(value));
    }

    cancelMedia() {
        if (this.gifDebounceId) {
            GLib.source_remove(this.gifDebounceId);
            this.gifDebounceId = 0;
        }
        this.gifRequest?.cancel();
        this.gifRequest = null;
    }

    _scheduleGifSearch() {
        this.cancelMedia();
        this.gifDebounceId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 350, () => {
            this.gifDebounceId = 0;
            this.searchGifs();
            return GLib.SOURCE_REMOVE;
        });
    }

    async searchGifs() {
        this.cancelMedia();
        const key = this.settings.get_string('klipy-key').trim();
        if (!key) {
            this.gifs = [];
            this.render();
            return;
        }
        const request = this.gifRequest = new Gio.Cancellable();
        this.feedback = 'Buscando no Klipy…';
        this.statusLabel.text = this.feedback;
        try {
            const results = await this.klipy.search(key, this.search.get_text().trim().slice(0, 120), request);
            if (request.is_cancelled()) return;
            this.gifs = results;
            this.page = 0;
            this.feedback = results.length ? `${results.length} GIFs · Klipy` : 'Nenhum GIF encontrado.';
            if (this.tab === 'gif' && this.isOpen) this.render();
        } catch {
            if (!request.is_cancelled()) {
                this.gifs = [];
                this.feedback = 'Não foi possível buscar GIFs no Klipy.';
                if (this.tab === 'gif' && this.isOpen) this.render();
            }
        }
    }

    async copyGif(gif) {
        this.cancelMedia();
        if (this.settings.get_string('gif-copy-mode') === 'link') {
            if (!gif.url) {
                this.statusLabel.text = 'URL do GIF indisponível.';
                return;
            }
            this.clip.set_text(TARGET, gif.url);
            this.close();
            return;
        }
        const request = this.gifRequest = new Gio.Cancellable();
        this.statusLabel.text = 'Baixando GIF…';
        try {
            const bytes = await this.klipy.download(gif.url, request);
            if (request.is_cancelled()) return;
            const res = await this.copyGifBytes(bytes, gif.title, request);
            if (request.is_cancelled()) return;
            if (!res.multiMime) {
                const confirmed = await new Promise(resolve =>
                    this.clip.get_content(TARGET, 'text/uri-list', (_, data) => resolve(data?.equal(res.uriBytes)))
                );
                if (request.is_cancelled()) return;
                if (!confirmed) throw new Error('Clipboard não confirmou o GIF');
            }
            this.close();
        } catch {
            this.store.pendingGifTitle = null;
            if (!request.is_cancelled()) this.statusLabel.text = 'Não foi possível copiar o GIF.';
        }
    }
});
