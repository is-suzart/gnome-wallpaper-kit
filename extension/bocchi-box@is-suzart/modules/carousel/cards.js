import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import St from 'gi://St';
import {HaloAnimator} from '../../bento/haloRing.js';
import {createRoundedMediaFrame} from '../../bento/roundedMedia.js';
import {geometry, neighbours} from './model.js';
import {hexToRgbaCss} from '../../palette.js';

const HALO_PAD = 22;
const CARD_RADIUS = 16;

export class Cards {
    constructor(parent, choose, isFavorite = () => false) {
        this.parent = parent;
        this.choose = choose;
        this.isFavorite = isFavorite;
        this.palette = null;
        this.items = [];
        this.cards = new Map();
        this.index = -1;
        this.dead = false;
        this._haloRect = {w: 0, h: 0};

        // Dedicated 60fps Bocchi Halo frame behind the active card (0% CPU when closed/unmapped)
        this._haloCanvas = new St.DrawingArea({
            reactive: false,
            visible: false,
        });
        this._haloCanvas.connect('repaint', area => this._drawHalo(area));
        this._haloAnimator = new HaloAnimator(this._haloCanvas, this.palette, {
            speed: 0.72,
            playing: false,
        });
        this.parent.add_child(this._haloCanvas);
    }

    setPalette(pal) {
        this.palette = pal;
        this._haloAnimator?.setPalette(pal);
        for (const [n, card] of this.cards)
            this._styleCard(card, n === this.index);
    }

    setActive(active) {
        const on = Boolean(active);
        this._haloAnimator?.setVisible(on);
        this._haloAnimator?.setPlaying(on);
        if (!on && this._haloCanvas)
            this._haloCanvas.visible = false;
    }

    triggerFlare() {
        this._haloAnimator?.triggerFlare();
    }

    _drawHalo(area) {
        const cr = area.get_context();
        const [cw, ch] = area.get_surface_size();
        const w = this._haloRect.w;
        const h = this._haloRect.h;
        if (cw <= 4 || ch <= 4 || w <= 4 || h <= 4) {
            cr.$dispose();
            return;
        }
        const x = Math.round((cw - w) / 2);
        const y = Math.round((ch - h) / 2);
        this._haloAnimator?.drawRoundedRectFrame(cr, x - 1, y - 1, w + 2, h + 2, CARD_RADIUS + 1, {
            lineWidth: 2.6,
            glowExtent: HALO_PAD - 2,
            flareExtent: HALO_PAD - 4,
        });
        cr.$dispose();
    }

    _styleCard(card, selected) {
        const pal = this.palette;
        if (!pal) return;
        const bg = hexToRgbaCss(pal.card, pal.light ? 0.90 : 0.78);
        if (selected) {
            // Active card uses the living Bocchi Halo canvas as its glowing holographic rim
            card.actor.set_style(`background-color: ${bg}; border: 1px solid ${hexToRgbaCss(pal.accent, 0.35)};`);
        } else {
            const border = hexToRgbaCss(pal.fg, pal.light ? 0.14 : 0.12);
            card.actor.set_style(`background-color: ${bg}; border: 1px solid ${border};`);
        }
    }

    refreshFavorite(n) {
        const card = this.cards.get(n);
        const item = this.items[n];
        if (!card || !item) return;
        card.badge.visible = this.isFavorite(item);
    }

    setItems(items) {
        if (items.length !== this.items.length || items.some((item, n) =>
            item.path !== this.items[n].path || item.stamp !== this.items[n].stamp))
            this.clear();
        this.items = items;
    }

    hideAll() {
        for (const card of this.cards.values())
            card.actor.hide();
        if (this._haloCanvas)
            this._haloCanvas.visible = false;
    }

    show(index, animate = true) {
        this.index = index;
        if (index < 0 || !this.items.length) {
            this.hideAll();
            return;
        }
        const visible = new Set(neighbours(index, this.items.length));
        for (const [n, card] of this.cards) {
            card.actor.show();
            if (!visible.has(n)) {
                this._destroyCard(card);
                this.cards.delete(n);
            }
        }
        for (const n of visible) {
            if (!this.cards.has(n))
                this._create(n);
        }
        const canAnimate = animate && St.Settings.get().enable_animations;
        let centerGeom = null;
        for (const [n, card] of this.cards) {
            const p = geometry(n - index, this.parent.width, this.parent.height);
            const isSelected = n === index;
            if (isSelected)
                centerGeom = p;
            const innerW = Math.max(1, p.width - 2);
            const innerH = Math.max(1, p.height - 2);
            card.innerW = innerW;
            card.innerH = innerH;
            card.actor.set_size(p.width, p.height);
            card.preview.set_size(innerW, innerH);
            this._fit(card);
            card.actor.remove_all_transitions();
            const params = {x: p.x, y: p.y, scale_x: p.scale, scale_y: p.scale, opacity: p.opacity};
            if (canAnimate)
                card.actor.ease({...params, duration: 200, mode: Clutter.AnimationMode.EASE_OUT_CUBIC});
            else
                card.actor.set(params);
            if (isSelected)
                card.actor.add_style_pseudo_class('selected');
            else
                card.actor.remove_style_pseudo_class('selected');
            this._styleCard(card, isSelected);
        }

        // Stack back-to-front, placing the living Halo canvas immediately behind the active card
        const ordered = [...this.cards.keys()].sort((a, b) => Math.abs(b - index) - Math.abs(a - index));
        for (const n of ordered) {
            if (n === index && centerGeom && this._haloCanvas) {
                this._haloRect = {w: centerGeom.width, h: centerGeom.height};
                this._haloCanvas.set_position(centerGeom.x - HALO_PAD, centerGeom.y - HALO_PAD);
                this._haloCanvas.set_size(centerGeom.width + HALO_PAD * 2, centerGeom.height + HALO_PAD * 2);
                this._haloCanvas.visible = true;
                this.parent.set_child_above_sibling(this._haloCanvas, null);
                this._haloCanvas.queue_repaint();
            }
            this.parent.set_child_above_sibling(this.cards.get(n).actor, null);
        }

        if (animate)
            this._haloAnimator?.triggerFlare();
    }

    _create(n) {
        const item = this.items[n];
        const preview = createRoundedMediaFrame(CARD_RADIUS - 1);
        const actor = new St.Button({
            style_class: 'wc-card',
            can_focus: true,
            accessible_name: item.name,
            child: preview,
        });
        actor.set_pivot_point(0.5, 0.5);
        actor.connect('clicked', () => this.choose(n));
        actor.connect('key-focus-in', () => {
            if (this.index !== n)
                this.choose(n, true);
        });
        this.parent.add_child(actor);
        const placeholder = new St.Icon({icon_name: 'image-x-generic-symbolic', icon_size: 40});
        preview.add_child(placeholder);

        // Own actor for the loaded texture so St.TextureCache cannot overwrite its size/position.
        const image = new Clutter.Actor({
            content_gravity: Clutter.ContentGravity.RESIZE_FILL,
        });
        preview.add_child(image);

        const badge = new St.Icon({
            icon_name: 'starred-symbolic',
            icon_size: 14,
            style_class: 'wc-card-badge',
            visible: this.isFavorite(item),
        });
        preview.add_child(badge);

        const loader = item.path ? St.TextureCache.get_default().load_file_async(
            Gio.File.new_for_path(item.path), 760, 440, 1, 1) : null;
        const card = {actor, preview, image, loader, loaderSignal: 0, placeholder, badge, innerW: 0, innerH: 0};
        this.cards.set(n, card);

        if (loader) {
            const onReady = () => {
                if (!loader.content)
                    return;
                image.content = loader.content;
                this._releaseLoader(card);
                placeholder.hide();
                this._fit(card);
            };
            card.loaderSignal = loader.connect('notify::content', onReady);
            onReady();
        }
    }

    _releaseLoader(card) {
        if (!card.loader)
            return;
        if (card.loaderSignal) {
            card.loader.disconnect(card.loaderSignal);
            card.loaderSignal = 0;
        }
        card.loader.content = null;
        card.loader.destroy();
        card.loader = null;
    }

    _destroyCard(card) {
        this._releaseLoader(card);
        card.actor.destroy();
    }

    _fit(card) {
        const {preview, image, placeholder, badge} = card;
        const width = card.innerW || preview.width;
        const height = card.innerH || preview.height;
        if (width <= 0 || height <= 0)
            return;
        placeholder.set_position(Math.round((width - 40) / 2), Math.round((height - 40) / 2));
        if (badge)
            badge.set_position(Math.max(10, width - 34), 10);
        if (!image.content)
            return;
        const [ok, w, h] = image.content.get_preferred_size();
        if (!ok || !w || !h)
            return;
        const scale = Math.max(width / w, height / h);
        const drawW = Math.ceil(w * scale);
        const drawH = Math.ceil(h * scale);
        image.set_size(drawW, drawH);
        image.set_position(Math.floor((width - drawW) / 2), Math.floor((height - drawH) / 2));
    }

    clear() {
        for (const card of this.cards.values())
            this._destroyCard(card);
        this.cards.clear();
        if (this._haloCanvas)
            this._haloCanvas.visible = false;
    }

    destroy() {
        this.dead = true;
        this.clear();
        this._haloAnimator?.destroy();
        this._haloAnimator = null;
        this._haloCanvas?.destroy();
        this._haloCanvas = null;
    }
}
