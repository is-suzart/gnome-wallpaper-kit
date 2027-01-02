import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GObject from 'gi://GObject';
import Pango from 'gi://Pango';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as ModalDialog from 'resource:///org/gnome/shell/ui/modalDialog.js';
import {GlassSurface} from '../../bento/glassSurface.js';
import {SpecularLine} from '../../bento/haloRing.js';
import {TabIndicator} from '../../bento/tabIndicator.js';
import {bindTactileButton} from '../../bento/tactile.js';
import {Cards} from './cards.js';
import {listImages} from './catalog.js';
import {favoriteKey, getFavorites, isFavorite, listFavorites, toggleFavorite} from './favorites.js';
import {position} from './model.js';
import {
    bocchiCardCss,
    contrastOnHex,
    hexToRgbaCss,
    PaletteWatcher,
} from '../../palette.js';
import {activateWallpaperItem} from './rotation.js';
import {configuredFolder} from './wallpaper.js';
import {currentUri} from './background.js';
import {engineState, hasEngine, isWorkshopStill, listWorkshop} from './workshop.js';

const ENTRANCE_MS = 190;

export const Carousel = GObject.registerClass(class Carousel extends ModalDialog.ModalDialog {
    _init(settings, preferences, publish, {onApplied = null, onShuffle = null, getLive = null} = {}) {
        super._init({
            styleClass: 'wc-dialog',
            destroyOnClose: false,
            shouldFadeIn: false,
            shouldFadeOut: false,
        });
        this.settings = settings;
        this.preferences = preferences;
        this.publish = publish;
        this.onApplied = onApplied;
        this.onShuffle = onShuffle;
        this.getLive = getLive;
        this.items = [];
        this.index = -1;
        this.currentSource = 'local';
        this.generation = 0;
        this.busy = false;
        this.loading = false;
        this.workshopEnabled = this.settings.get_boolean('engine-enabled') && hasEngine();
        this.closed = true;
        this._paletteWatcher = new PaletteWatcher(pal => this._applyPalette(pal), 'Wallpaper Carousel');
        this._palette = this._paletteWatcher.palette;

        this._build();
        this._setupGlass();
        this._applyPalette(this._palette);

        this._favChangedId = this.settings.connect('changed::favorites', () => this._updateShuffleButton());
        this.connect('closed', () => {
            this.closed = true;
            this.cards?.setActive(false);
            this._glass?.setSuppressed(false);
            this._glass?.setActive(false);
            this.cancel?.cancel();
        });
        this.connect('destroy', () => {
            if (this._favChangedId) this.settings.disconnect(this._favChangedId);
            this._favChangedId = 0;
            this._specularLine?.destroy();
            this._specularLine = null;
            this._tabIndicator?.destroy();
            this._tabIndicator = null;
            this._glass?.destroy();
            this._glass = null;
            this._paletteWatcher?.destroy();
            this._paletteWatcher = null;
            this.cancel?.cancel();
            this.popModal();
            this.cards.destroy();
            this.publishCancel?.cancel();
        });
    }

    close() {
        this.closed = true;
        this.cards?.setActive(false);
        this._surface?.remove_all_transitions();
        this._glass?.setSuppressed(false);
        this._glass?.setActive(false);
        this.generation++;
        this.cancel?.cancel();
        this.busy = false;
        this.loading = false;
        super.close();
    }

    _setupGlass() {
        // Keep modal click-outside-to-close (_eventBlocker) without darkening the wallpaper.
        // Leave ModalDialog's native centering intact (same as Clipboard & Auth) so the dialog
        // never drifts off-center on open or caption changes.
        if (this._lightbox) {
            this._lightbox.destroy();
            this._lightbox = null;
        }
        this._surface = this.contentLayout.get_parent();

        // Top 1.5px crystal specular highlight matching Bocchi Island & Bocchi Auth
        this._specularLine = new SpecularLine(this._palette, {marginH: 28, height: 2});
        this._surface.insert_child_at_index(this._specularLine.actor, 0);

        this._glass = new GlassSurface({
            surface: this._surface,
            host: this._surface.get_parent() ?? this.dialogLayout,
            radius: 24,
            blurRadius: 38,
            alphaDark: 0.54,
            alphaOled: 0.72,
            alphaLight: 0.80,
        });
    }

    _playEntrance() {
        if (!this._surface)
            return;
        this._surface.remove_all_transitions();
        const anim = St.Settings.get().enable_animations !== false;
        if (!anim) {
            this._surface.translation_y = 0;
            this._surface.set_scale(1, 1);
            this._glass?.setSuppressed(false);
            this._glass?.syncGeometry();
            return;
        }
        this._glass?.setSuppressed(true);
        this._surface.set_pivot_point(0.5, 0.5);
        this._surface.translation_y = 12;
        this._surface.set_scale(0.975, 0.975);
        this._surface.ease({
            translation_y: 0,
            scale_x: 1.0,
            scale_y: 1.0,
            duration: ENTRANCE_MS,
            mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
            onComplete: () => {
                if (this.closed)
                    return;
                this._glass?.setSuppressed(false);
                this._glass?.syncGeometry();
            },
        });
    }

    _applyPalette(pal) {
        this._palette = pal;
        if (!pal) return;
        this._glass?.applyPalette(pal);
        this._specularLine?.applyPalette(pal);
        this._titleLabel?.set_style(`color: ${pal.fg};`);
        const cardCss = bocchiCardCss(pal);
        this._countBadge?.set_style(`${cardCss} color: ${pal.muted};`);
        this._kindBadge?.set_style(`${cardCss} color: ${pal.muted};`);
        this._tabWrap?.set_style(cardCss);
        this._tabIndicator?.setColor(hexToRgbaCss(pal.accent, pal.light ? 0.24 : 0.22));
        this._syncSourcePills(false);
        const iconCss = `${cardCss} color: ${pal.fg};`;
        for (const btn of [this.shuffleButton, this._prefsBtn, this._closeBtn])
            btn?.set_style(iconCss);
        this._syncStarStyle();
        this.caption?.set_style(`color: ${pal.fg};`);
        this.hint?.set_style(`color: ${pal.muted};`);
        this.applyButton?.set_style(
            `background-color: ${pal.accent}; color: ${contrastOnHex(pal.accent)}; border: none;`
        );
        this.cards?.setPalette(pal);
    }

    _syncStarStyle() {
        const pal = this._palette;
        if (!pal || !this.starButton)
            return;
        const fav = this.starButton.has_style_class_name('is-favorite');
        if (fav) {
            this.starButton.set_style(
                `background-color: ${hexToRgbaCss(pal.accent, pal.light ? 0.22 : 0.20)}; ` +
                `border: 1px solid ${hexToRgbaCss(pal.accent, 0.38)};`
            );
        } else {
            this.starButton.set_style(`${bocchiCardCss(pal)} color: ${pal.muted};`);
        }
    }

    _syncSourcePills(animate = false) {
        const pal = this._palette;
        if (!pal || !this.sources) return;
        let activeBtn = null;
        for (const [id, button] of this.sources) {
            const active = this.currentSource === id;
            button.checked = active;
            if (active) {
                activeBtn = button;
                button.set_style(`color: ${pal.fg}; font-weight: 700;`);
            } else {
                button.set_style(`color: ${pal.muted}; font-weight: 600;`);
            }
        }
        if (activeBtn && this._tabIndicator) {
            this._tabIndicator.select(activeBtn, animate);
            if (animate)
                this._tabIndicator.pulse(activeBtn, pal);
        }
    }

    _build() {
        // Header: Left (Title + count pill) · Center (TabIndicator capsule) · Right (36px circle actions)
        const top = new St.BoxLayout({
            x_expand: true,
            style_class: 'wc-toolbar',
            y_align: Clutter.ActorAlign.CENTER,
        });

        const leftGroup = new St.BoxLayout({
            style_class: 'wc-title-group',
            y_align: Clutter.ActorAlign.CENTER,
            x_expand: true,
            x_align: Clutter.ActorAlign.START,
        });
        this._titleLabel = new St.Label({
            text: 'Wallpapers',
            style_class: 'wc-title',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._countBadge = new St.Label({
            text: '',
            style_class: 'wc-count-badge',
            y_align: Clutter.ActorAlign.CENTER,
            visible: false,
        });
        leftGroup.add_child(this._titleLabel);
        leftGroup.add_child(this._countBadge);
        top.add_child(leftGroup);

        // Center sliding capsule TabIndicator (canonical Bocchi Material Bento pattern)
        this._tabWrap = new St.Bin({
            style_class: 'wc-tabbar',
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
        });
        const tabRow = new St.BoxLayout({
            style_class: 'wc-tab-row',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this.sources = new Map();
        for (const [source, label] of [['local', 'Imagens'], ['workshop', 'Workshop'], ['favorites', 'Favoritos']]) {
            const button = bindTactileButton(new St.Button({
                label,
                style_class: 'wc-tab',
                can_focus: true,
                y_align: Clutter.ActorAlign.CENTER,
            }), {hoverScale: 1.03, pressScale: 0.95});
            button.connect('clicked', () => {
                if (this.currentSource !== source)
                    this._loadSource(source, null, true);
            });
            this.sources.set(source, button);
            tabRow.add_child(button);
        }
        this._tabIndicator = new TabIndicator(tabRow);
        this._tabWrap.set_child(this._tabIndicator.actor);
        top.add_child(this._tabWrap);
        this.setWorkshopEnabled(this.workshopEnabled);

        // Right circular action buttons (36x36 matching Clipboard & Tweaks)
        const rightGroup = new St.BoxLayout({
            style_class: 'wc-actions-group',
            y_align: Clutter.ActorAlign.CENTER,
            x_expand: true,
            x_align: Clutter.ActorAlign.END,
        });
        this.shuffleButton = bindTactileButton(new St.Button({
            style_class: 'wc-icon',
            can_focus: true,
            accessible_name: 'Sortear favorito',
            child: new St.Icon({icon_name: 'media-playlist-shuffle-symbolic'}),
        }), {hoverScale: 1.07, pressScale: 0.92});
        this.shuffleButton.connect('clicked', () => {
            if (!this.onShuffle) return;
            this.close();
            this.onShuffle();
        });
        rightGroup.add_child(this.shuffleButton);
        this._updateShuffleButton();

        this._prefsBtn = bindTactileButton(new St.Button({
            style_class: 'wc-icon',
            can_focus: true,
            accessible_name: 'Preferências',
            child: new St.Icon({icon_name: 'emblem-system-symbolic'}),
        }), {hoverScale: 1.07, pressScale: 0.92});
        this._prefsBtn.connect('clicked', () => { this.close(); this.preferences(); });
        rightGroup.add_child(this._prefsBtn);

        this._closeBtn = bindTactileButton(new St.Button({
            style_class: 'wc-icon',
            can_focus: true,
            accessible_name: 'Fechar',
            child: new St.Icon({icon_name: 'window-close-symbolic'}),
        }), {hoverScale: 1.07, pressScale: 0.92});
        this._closeBtn.connect('clicked', () => this.close());
        rightGroup.add_child(this._closeBtn);
        top.add_child(rightGroup);
        this.contentLayout.add_child(top);

        // Bento Deck stage (straight cards + living Bocchi Halo frame)
        this.cardsStage = new St.Widget({style_class: 'wc-stage', clip_to_allocation: true});
        this.contentLayout.add_child(this.cardsStage);
        this.cards = new Cards(this.cardsStage, (n, focusOnly = false) => {
            if (n === this.index && !focusOnly)
                this._apply();
            else
                this.select(n);
        }, item => isFavorite(this.settings, item));

        // Clean Bento Footer
        const footer = new St.BoxLayout({
            x_expand: true,
            style_class: 'wc-footer',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this.starIcon = new St.Icon({icon_name: 'non-starred-symbolic', icon_size: 16});
        this.starButton = bindTactileButton(new St.Button({
            style_class: 'wc-star',
            can_focus: true,
            accessible_name: 'Favoritar wallpaper',
            child: this.starIcon,
            y_align: Clutter.ActorAlign.CENTER,
            visible: false,
        }), {hoverScale: 1.08, pressScale: 0.90});
        this.starButton.connect('clicked', () => this._toggleFavorite());
        footer.add_child(this.starButton);

        const metaCol = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
            style_class: 'wc-meta',
            y_align: Clutter.ActorAlign.CENTER,
        });
        const captionRow = new St.BoxLayout({
            style_class: 'wc-caption-row',
            y_align: Clutter.ActorAlign.CENTER,
            x_expand: true,
        });
        this.caption = new St.Label({
            text: 'Carregando…',
            style_class: 'wc-caption',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this.caption.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        this._kindBadge = new St.Label({
            text: '',
            style_class: 'wc-kind-badge',
            y_align: Clutter.ActorAlign.CENTER,
            visible: false,
        });
        captionRow.add_child(this.caption);
        captionRow.add_child(this._kindBadge);
        metaCol.add_child(captionRow);

        this.hint = new St.Label({
            text: '← → ou scroll · F favoritar · Enter aplicar · Esc sair',
            style_class: 'wc-hint',
            x_align: Clutter.ActorAlign.START,
        });
        this.hint.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        metaCol.add_child(this.hint);
        footer.add_child(metaCol);

        this.applyButton = bindTactileButton(new St.Button({
            label: 'Aplicar',
            style_class: 'wc-apply',
            can_focus: true,
            y_align: Clutter.ActorAlign.CENTER,
        }), {hoverScale: 1.04, pressScale: 0.94});
        this.applyButton.connect('clicked', () => this._apply());
        footer.add_child(this.applyButton);
        this.contentLayout.add_child(footer);

        this.buttonLayout.hide();

        const keys = new Clutter.KeyController();
        keys.connect('key-press', () => {
            const [, key] = keys.get_key();
            if ([Clutter.KEY_Left, Clutter.KEY_h].includes(key)) this.select(this.index - 1);
            else if ([Clutter.KEY_Right, Clutter.KEY_l].includes(key)) this.select(this.index + 1);
            else if (key === Clutter.KEY_Home) this.select(0);
            else if (key === Clutter.KEY_End) this.select(this.items.length - 1);
            else if ([Clutter.KEY_f, Clutter.KEY_F].includes(key)) this._toggleFavorite();
            else if ([Clutter.KEY_Return, Clutter.KEY_KP_Enter].includes(key)) this._apply();
            else if (key === Clutter.KEY_Escape) this.close();
            else return Clutter.EVENT_PROPAGATE;
            return Clutter.EVENT_STOP;
        });
        this.dialogLayout.add_action_full('wc-keys', Clutter.EventPhase.CAPTURE, keys);

        const scroll = new Clutter.ScrollController({
            flags: Clutter.ScrollControllerFlags.DISCRETE | Clutter.ScrollControllerFlags.SCROLL_VERTICAL,
        });
        scroll.connect('scroll', (_controller, _sprite, _source, _dx, dy) => {
            if (dy) this.select(this.index + Math.sign(dy));
        });
        this.add_action_full('wc-scroll', Clutter.EventPhase.CAPTURE, scroll);

        const outside = new Clutter.ClickGesture();
        outside.connect('may-recognize', () => {
            const {x, y} = outside.get_coords_abs();
            const box = this.contentLayout.get_parent();
            const [bx, by] = box.get_transformed_position();
            const [bw, bh] = box.get_transformed_size();
            return x < bx || x > bx + bw || y < by || y > by + bh;
        });
        outside.connect('recognize', () => this.close());
        this.add_action_full('wc-outside', Clutter.EventPhase.CAPTURE, outside);
    }

    async toggle() {
        if (!this.closed) { this.close(); return; }
        // Match ModalDialog's primaryMonitor constraint so width never mismatches the centered container
        const monitor = Main.layoutManager.primaryMonitor ?? Main.layoutManager.currentMonitor;
        const stageW = Math.min(980, Math.max(560, Math.round(monitor.width * 0.68)));
        const stageH = Math.max(216, Math.min(254, Math.round(monitor.height * 0.27)));
        this.cardsStage.set_size(stageW, stageH);
        this.contentLayout.set_width(stageW);

        this.closed = false;
        if (!this.open()) { this.closed = true; return; }
        this._glass?.setActive(true);
        this.cards?.setActive(true);
        this._playEntrance();
        this._tabIndicator?.syncAfterLayout();

        this.cancel = new Gio.Cancellable();
        this.loading = true;
        const generation = ++this.generation;
        const engine = this.workshopEnabled ? await engineState(this.cancel).catch(() => null) : null;
        if (this.closed || generation !== this.generation) return;
        this.loading = false;
        const workshop = engine && (engine.animated || isWorkshopStill(currentUri()));
        await this._loadSource(workshop ? 'workshop' : 'local', engine?.current_id, false);
    }

    setWorkshopEnabled(enabled) {
        this.workshopEnabled = enabled;
        const workshopBtn = this.sources.get('workshop');
        if (workshopBtn) workshopBtn.visible = enabled;
        this._tabIndicator?.syncAfterLayout();
        if (!enabled && !this.closed && workshopBtn?.checked)
            this.close();
    }

    _updateShuffleButton() {
        if (!this.shuffleButton) return;
        const hasFavs = getFavorites(this.settings).size > 0;
        this.shuffleButton.visible = hasFavs && !!this.onShuffle;
    }

    _updateStar(item) {
        if (!item) {
            this.starButton.visible = false;
            return;
        }
        const fav = isFavorite(this.settings, item);
        this.starButton.visible = true;
        this.starIcon.icon_name = fav ? 'starred-symbolic' : 'non-starred-symbolic';
        this.starButton.accessible_name = fav ? 'Remover dos favoritos' : 'Adicionar aos favoritos';
        if (fav)
            this.starButton.add_style_class_name('is-favorite');
        else
            this.starButton.remove_style_class_name('is-favorite');
        this._syncStarStyle();
    }

    _itemKindLabel(item) {
        if (!item) return '';
        if (item.id) {
            if (item.type === 'web') return 'Prévia estática';
            if (item.type === 'video') return 'Vídeo · Workshop';
            return 'Cena 60fps';
        }
        return 'Imagem local';
    }

    _toggleFavorite() {
        if (this.busy || this.loading || this.index < 0 || this.closed) return;
        const item = this.items[this.index];
        const fav = toggleFavorite(this.settings, item);
        this._updateShuffleButton();
        this.cards.triggerFlare();
        if (this.currentSource === 'favorites' && !fav) {
            const nextItems = this.items.filter((_, idx) => idx !== this.index);
            this.items = nextItems;
            this.cards.setItems(this.items);
            if (!this.items.length) {
                this.index = -1;
                this._updateStar(null);
                this._countBadge.visible = false;
                this._kindBadge.visible = false;
                this.caption.text = 'Nenhum favorito ainda';
                this.hint.text = 'Aperte F ou clique na estrela em Imagens ou Workshop para favoritar.';
                return;
            }
            this.select(Math.min(this.index, this.items.length - 1), false);
            return;
        }
        this.cards.refreshFavorite(this.index);
        this._updateStar(item);
    }

    async _loadSource(source, currentId = null, animateTab = true) {
        if (this.closed || this.loading || this.busy) return;
        if (source === 'workshop' && !this.workshopEnabled) return;
        this.loading = true;
        this.currentSource = source;
        const generation = this.generation;
        const cancel = this.cancel;
        const workshop = source === 'workshop';
        const favorites = source === 'favorites';
        this._syncSourcePills(animateTab);
        this.caption.text = favorites ? 'Carregando favoritos…'
            : (workshop ? 'Carregando Workshop…' : 'Carregando imagens…');
        this.hint.text = '';
        this._countBadge.visible = false;
        this._kindBadge.visible = false;
        this._updateStar(null);
        this.items = [];
        this.cards.hideAll();
        this.index = -1;
        try {
            const result = favorites
                ? await listFavorites(this.settings, this.workshopEnabled, cancel)
                : (workshop ? await listWorkshop(cancel) : await listImages(configuredFolder(this.settings), cancel));
            if ((workshop || (favorites && this.workshopEnabled)) && !currentId)
                currentId = (await engineState(cancel).catch(() => null))?.current_id ?? null;
            if (this.closed || generation !== this.generation) return;
            this.items = result.images;
            this.cards.setItems(this.items);
            if (!this.items.length) {
                this.caption.text = favorites ? 'Nenhum favorito ainda'
                    : (workshop ? 'Nenhum wallpaper no Workshop' : 'Nenhuma imagem nesta pasta');
                this.hint.text = favorites ? 'Aperte F ou clique na estrela em Imagens ou Workshop para favoritar.'
                    : (workshop ? 'Inscreva-se em um wallpaper pelo Steam.'
                        : 'Escolha uma pasta com PNG, JPEG ou WebP nas preferências.');
                return;
            }
            this.hint.text = result.truncated
                ? 'Lista limitada a 2000 imagens / 10000 arquivos · ajuste a pasta se necessário'
                : '← → ou scroll · F favoritar · Enter aplicar · Esc sair';
            let selected = -1;
            if (favorites) {
                const uri = currentUri();
                const activeKey = (currentId && isWorkshopStill(uri)) || (this.workshopEnabled && currentId)
                    ? `workshop:${currentId}` : null;
                selected = this.items.findIndex(i =>
                    (activeKey && favoriteKey(i) === activeKey) || (!i.id && i.uri === uri));
            } else {
                selected = workshop ? this.items.findIndex(i => i.id === currentId)
                    : this.items.findIndex(i => i.uri === currentUri());
            }
            this.select(Math.max(0, selected), false);
        } catch (error) {
            if (!this.closed && generation === this.generation && !cancel.is_cancelled()) {
                this.caption.text = favorites ? 'Não foi possível carregar os favoritos'
                    : (workshop ? 'Não foi possível abrir o Workshop' : 'Não foi possível abrir a pasta');
                this.hint.text = error.message;
            }
        } finally {
            if (generation === this.generation) this.loading = false;
        }
    }

    select(n, animate = true) {
        if (this.busy || !this.items.length) return;
        this.index = position(n, this.items.length);
        this.cards.show(this.index, animate);
        const item = this.items[this.index];
        this.caption.text = item.name;
        this._countBadge.text = `${this.index + 1} / ${this.items.length}`;
        this._countBadge.visible = true;
        const kind = this._itemKindLabel(item);
        this._kindBadge.text = kind;
        this._kindBadge.visible = Boolean(kind);
        this._updateStar(item);
    }

    async _apply() {
        if (this.busy || this.loading || this.index < 0 || this.closed) return;
        this.busy = true;
        this.cards.triggerFlare();
        const item = this.items[this.index];
        const cancel = this.cancel;
        const generation = this.generation;
        try {
            const still = await activateWallpaperItem(item, cancel, msg => {
                if (!this.closed && generation === this.generation)
                    this.hint.text = msg;
            }, this.getLive);
            if (this.closed || generation !== this.generation) return;
            this.onApplied?.();
            const sync = this.settings.get_boolean('sync-gdm');
            this.close();
            if (sync) {
                this.publishCancel?.cancel();
                const publishCancel = new Gio.Cancellable();
                this.publishCancel = publishCancel;
                this.publish(still, publishCancel).catch(error => {
                    if (!publishCancel.is_cancelled())
                        Main.notify('Wallpaper aplicado', `Não foi possível sincronizar o login: ${error.message}`);
                });
            }
            if (item.type === 'web')
                Main.notify('Wallpaper aplicado', 'O wallpaper web foi aplicado como imagem estática.');
            else if (still.preview)
                Main.notify('Wallpaper aplicado', 'As cores e o fundo estático usam a prévia do Workshop.');
        } catch (error) {
            if (!this.closed && generation === this.generation) {
                this.caption.text = 'Não foi possível concluir';
                this.hint.text = error.message;
            }
        } finally {
            if (generation === this.generation) this.busy = false;
        }
    }
});
