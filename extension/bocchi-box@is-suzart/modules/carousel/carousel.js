import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GObject from 'gi://GObject';
import Pango from 'gi://Pango';
import Shell from 'gi://Shell';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as ModalDialog from 'resource:///org/gnome/shell/ui/modalDialog.js';
import {GlassSurface} from '../../bento/glassSurface.js';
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

export const Carousel = GObject.registerClass(class Carousel extends ModalDialog.ModalDialog {
    _init(settings, preferences, publish, {onApplied = null, onShuffle = null, getLive = null} = {}) {
        super._init({styleClass: 'wc-dialog', destroyOnClose: false,
            shouldFadeIn: false, shouldFadeOut: false});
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
            this._glass?.setActive(false);
            this.cancel?.cancel();
        });
        this.connect('destroy', () => {
            if (this._favChangedId) this.settings.disconnect(this._favChangedId);
            this._favChangedId = 0;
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
        this._glass?.setActive(false);
        this.generation++;
        this.cancel?.cancel();
        this.busy = false;
        this.loading = false;
        super.close();
    }

    _setupGlass() {
        // Keep modal click-outside-to-close (_eventBlocker) without darkening the wallpaper.
        if (this._lightbox) {
            this._lightbox.destroy();
            this._lightbox = null;
        }
        this._backgroundBin.set({
            x_expand: true,
            y_expand: true,
            x_align: Clutter.ActorAlign.FILL,
            y_align: Clutter.ActorAlign.FILL,
        });
        this.dialogLayout.set({
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.END,
        });
        this._surface = this.contentLayout.get_parent();
        this._glass = new GlassSurface({
            surface: this._surface,
            host: this._surface.get_parent() ?? this.dialogLayout,
            radius: 20,
            blurRadius: 38,
            alphaDark: 0.56,
            alphaOled: 0.72,
            alphaLight: 0.80,
        });
    }

    _applyPalette(pal) {
        this._palette = pal;
        if (!pal) return;
        this._glass?.applyPalette(pal);
        this._titleLabel?.set_style(`color: ${pal.fg};`);
        this._syncSourcePills();
        const iconCss = `${bocchiCardCss(pal)} color: ${pal.fg};`;
        for (const btn of [this.shuffleButton, this._prefsBtn, this._closeBtn])
            btn?.set_style(iconCss);
        this.caption?.set_style(`color: ${pal.fg};`);
        this.hint?.set_style(`color: ${pal.muted};`);
        this.applyButton?.set_style(
            `background-color: ${pal.accent}; color: ${contrastOnHex(pal.accent)}; border: none;`
        );
        this.cards?.setPalette(pal);
    }

    _syncSourcePills() {
        const pal = this._palette;
        if (!pal || !this.sources) return;
        for (const [id, button] of this.sources) {
            const active = this.currentSource === id;
            button.checked = active;
            if (active) {
                button.set_style(
                    `background-color: ${pal.accent}; color: ${contrastOnHex(pal.accent)}; ` +
                    'border: none; font-weight: 700;'
                );
            } else {
                button.set_style(
                    `background-color: ${hexToRgbaCss(pal.cardAlt, pal.light ? 0.88 : 0.72)}; ` +
                    `color: ${pal.muted}; border: none; font-weight: 600;`
                );
            }
        }
    }

    _build() {
        const top = new St.BoxLayout({x_expand: true, style_class: 'wc-toolbar'});
        this._titleLabel = new St.Label({text: 'Wallpapers', style_class: 'wc-title', x_expand: true,
            y_align: Clutter.ActorAlign.CENTER});
        top.add_child(this._titleLabel);
        this.sources = new Map();
        for (const [source, label] of [['local', 'Imagens'], ['workshop', 'Workshop'], ['favorites', 'Favoritos']]) {
            const button = bindTactileButton(new St.Button({
                label, style_class: 'wc-pill', can_focus: true,
            }), {hoverScale: 1.03, pressScale: 0.95});
            button.connect('clicked', () => this._loadSource(source));
            this.sources.set(source, button);
            top.add_child(button);
        }
        this.setWorkshopEnabled(this.workshopEnabled);
        this.shuffleButton = bindTactileButton(new St.Button({style_class: 'wc-icon', can_focus: true,
            accessible_name: 'Sortear favorito', child: new St.Icon({icon_name: 'media-playlist-shuffle-symbolic'})}),
        {hoverScale: 1.07, pressScale: 0.92});
        this.shuffleButton.connect('clicked', () => {
            if (!this.onShuffle) return;
            this.close();
            this.onShuffle();
        });
        top.add_child(this.shuffleButton);
        this._updateShuffleButton();
        this._prefsBtn = bindTactileButton(new St.Button({style_class: 'wc-icon', can_focus: true,
            accessible_name: 'Preferências', child: new St.Icon({icon_name: 'emblem-system-symbolic'})}),
        {hoverScale: 1.07, pressScale: 0.92});
        this._prefsBtn.connect('clicked', () => { this.close(); this.preferences(); });
        top.add_child(this._prefsBtn);
        this._closeBtn = bindTactileButton(new St.Button({style_class: 'wc-icon', can_focus: true,
            accessible_name: 'Fechar', child: new St.Icon({icon_name: 'window-close-symbolic'})}),
        {hoverScale: 1.07, pressScale: 0.92});
        this._closeBtn.connect('clicked', () => this.close());
        top.add_child(this._closeBtn);
        this.contentLayout.add_child(top);
        this.cardsStage = new St.Widget({style_class: 'wc-stage', clip_to_allocation: true});
        this.contentLayout.add_child(this.cardsStage);
        this.cards = new Cards(this.cardsStage, (n, focusOnly = false) => {
            if (n === this.index && !focusOnly)
                this._apply();
            else
                this.select(n);
        }, item => isFavorite(this.settings, item));

        const footer = new St.BoxLayout({x_expand: true, style_class: 'wc-footer', y_align: Clutter.ActorAlign.CENTER});
        const metaCol = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL, x_expand: true, style_class: 'wc-meta',
        });
        const captionRow = new St.BoxLayout({style_class: 'wc-caption-row', y_align: Clutter.ActorAlign.CENTER});
        this.starIcon = new St.Icon({icon_name: 'non-starred-symbolic'});
        this.starButton = bindTactileButton(new St.Button({style_class: 'button wc-star', can_focus: true,
            accessible_name: 'Favoritar wallpaper', child: this.starIcon, visible: false}),
        {hoverScale: 1.1, pressScale: 0.88});
        this.starButton.connect('clicked', () => this._toggleFavorite());
        this.caption = new St.Label({text: 'Carregando…', style_class: 'wc-caption',
            y_align: Clutter.ActorAlign.CENTER});
        this.caption.clutter_text.ellipsize = Pango.EllipsizeMode.MIDDLE;
        captionRow.add_child(this.starButton);
        captionRow.add_child(this.caption);
        metaCol.add_child(captionRow);
        this.hint = new St.Label({text: '← → ou scroll · F favoritar · Enter aplicar · Esc sair',
            style_class: 'wc-hint', x_align: Clutter.ActorAlign.START});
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
        const scroll = new Clutter.ScrollController({flags:
            Clutter.ScrollControllerFlags.DISCRETE | Clutter.ScrollControllerFlags.SCROLL_VERTICAL});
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
        const monitor = Main.layoutManager.currentMonitor ?? Main.layoutManager.primaryMonitor;
        const stageW = Math.min(1160, Math.max(540, Math.round(monitor.width * 0.72)));
        const stageH = Math.max(188, Math.min(248, Math.round(monitor.height * 0.24)));
        this.cardsStage.set_size(stageW, stageH);
        this.closed = false;
        if (!this.open()) { this.closed = true; return; }
        this._glass?.setActive(true);
        this.cancel = new Gio.Cancellable();
        this.loading = true;
        const generation = ++this.generation;
        const engine = this.workshopEnabled ? await engineState(this.cancel).catch(() => null) : null;
        if (this.closed || generation !== this.generation) return;
        this.loading = false;
        const workshop = engine && (engine.animated || isWorkshopStill(currentUri()));
        await this._loadSource(workshop ? 'workshop' : 'local', engine?.current_id);
    }

    setWorkshopEnabled(enabled) {
        this.workshopEnabled = enabled;
        const workshopBtn = this.sources.get('workshop');
        if (workshopBtn) workshopBtn.visible = enabled;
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
    }

    _toggleFavorite() {
        if (this.busy || this.loading || this.index < 0 || this.closed) return;
        const item = this.items[this.index];
        const fav = toggleFavorite(this.settings, item);
        this._updateShuffleButton();
        if (this.currentSource === 'favorites' && !fav) {
            const nextItems = this.items.filter((_, idx) => idx !== this.index);
            this.items = nextItems;
            this.cards.setItems(this.items);
            if (!this.items.length) {
                this.index = -1;
                this._updateStar(null);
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

    async _loadSource(source, currentId = null) {
        if (this.closed || this.loading || this.busy) return;
        if (source === 'workshop' && !this.workshopEnabled) return;
        this.loading = true;
        this.currentSource = source;
        const generation = this.generation;
        const cancel = this.cancel;
        const workshop = source === 'workshop';
        const favorites = source === 'favorites';
        this._syncSourcePills();
        this.caption.text = favorites ? 'Carregando favoritos…'
            : (workshop ? 'Carregando Workshop…' : 'Carregando imagens…');
        this.hint.text = '';
        this._updateStar(null);
        this.items = [];
        for (const card of this.cards.cards.values()) card.actor.hide();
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
                : '← → ou scroll para navegar · F favoritar · Enter aplicar · Esc sair';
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
        const mode = item.type === 'web' ? ' · Prévia estática' : '';
        this.caption.text = `${item.name}${mode}   ·   ${this.index + 1} / ${this.items.length}`;
        this._updateStar(item);
    }

    async _apply() {
        if (this.busy || this.loading || this.index < 0 || this.closed) return;
        this.busy = true;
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
