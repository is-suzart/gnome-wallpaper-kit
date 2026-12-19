import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import Graphene from 'gi://Graphene';
import St from 'gi://St';
import {createRoundedMediaFrame} from '../../bento/roundedMedia.js';
import {geometry, neighbours} from './model.js';
import {hexToRgbaCss} from '../../palette.js';

export class Cards {
    constructor(parent, choose, isFavorite = () => false) {
        this.parent = parent;
        this.choose = choose;
        this.isFavorite = isFavorite;
        this.palette = null;
        this.items = [];
        this.cards = new Map();
        this.dead = false;
    }

    setPalette(pal) {
        this.palette = pal;
        for (const [n, card] of this.cards)
            this._styleCard(card, n === this.index);
    }

    _styleCard(card, selected) {
        const pal = this.palette;
        if (!pal) return;
        const bg = hexToRgbaCss(pal.card, pal.light ? 0.90 : 0.78);
        const border = selected
            ? pal.accent
            : hexToRgbaCss(pal.fg, pal.light ? 0.14 : 0.12);
        card.actor.set_style(`background-color: ${bg}; border: 2px solid ${border};`);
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

    show(index, animate = true) {
        this.index = index;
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
        for (const [n, card] of this.cards) {
            const p = geometry(n - index, this.parent.width, this.parent.height);
            const innerW = Math.max(1, p.width - 4);
            const innerH = Math.max(1, p.height - 4);
            card.innerW = innerW;
            card.innerH = innerH;
            card.actor.set_size(p.width, p.height);
            card.preview.set_size(innerW, innerH);
            this._fit(card);
            card.actor.remove_all_transitions();
            const params = {x: p.x, y: p.y, scale_x: p.scale, scale_y: p.scale, opacity: p.opacity};
            if (canAnimate)
                card.actor.ease({...params, duration: 180, mode: Clutter.AnimationMode.EASE_OUT_CUBIC});
            else
                card.actor.set(params);
            if (n === index)
                card.actor.add_style_pseudo_class('selected');
            else
                card.actor.remove_style_pseudo_class('selected');
            this._styleCard(card, n === index);
        }
        const ordered = [...this.cards.keys()].sort((a, b) => Math.abs(b - index) - Math.abs(a - index));
        for (const n of ordered)
            this.parent.set_child_above_sibling(this.cards.get(n).actor, null);
    }

    _create(n) {
        const item = this.items[n];
        const preview = createRoundedMediaFrame(10);
        const actor = new St.Button({
            style_class: 'wc-card', can_focus: true,
            accessible_name: item.name,
            child: preview,
        });
        actor.set_pivot_point(0.5, 0.5);
        const skew = new Graphene.Matrix();
        skew.init_from_2d(1, 0, -0.14, 1, 0, 0);
        actor.set_transform(skew);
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
            icon_size: 15,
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
            badge.set_position(Math.max(8, width - 32), 8);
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
    }

    destroy() {
        this.dead = true;
        this.clear();
    }
}
