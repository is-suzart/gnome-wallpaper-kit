import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import Graphene from 'gi://Graphene';
import St from 'gi://St';
import {geometry, neighbours} from './model.js';

export class Cards {
    constructor(parent, choose, isFavorite = () => false) {
        this.parent = parent;
        this.choose = choose;
        this.isFavorite = isFavorite;
        this.items = [];
        this.cards = new Map();
        this.dead = false;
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
                card.actor.destroy();
                this.cards.delete(n);
            }
        }
        for (const n of visible) {
            if (!this.cards.has(n))
                this._create(n);
        }
        const reduced = St.Settings.get().reduced_motion === St.ReducedMotion.REDUCE;
        for (const [n, card] of this.cards) {
            const p = geometry(n - index, this.parent.width, this.parent.height);
            card.actor.set_size(p.width, p.height);
            card.preview.set_size(p.width - 4, p.height - 4);
            this._fit(card);
            card.actor.remove_all_transitions();
            const params = {x: p.x, y: p.y, scale_x: p.scale, scale_y: p.scale, opacity: p.opacity};
            if (animate && !reduced)
                card.actor.ease({...params, duration: 180, mode: Clutter.AnimationMode.EASE_OUT_CUBIC});
            else
                card.actor.set(params);
            if (n === index)
                card.actor.add_style_pseudo_class('selected');
            else
                card.actor.remove_style_pseudo_class('selected');
        }
        const ordered = [...this.cards.keys()].sort((a, b) => Math.abs(b - index) - Math.abs(a - index));
        for (const n of ordered)
            this.parent.set_child_above_sibling(this.cards.get(n).actor, null);
    }

    _create(n) {
        const item = this.items[n];
        const preview = new Clutter.Actor({clip_to_allocation: true});
        const actor = new St.Button({
            style_class: 'wc-card', can_focus: true,
            accessible_name: item.name,
            child: preview,
        });
        actor.set_pivot_point(0.5, 0.5);
        const skew = new Graphene.Matrix();
        skew.init_from_2d(1, 0, -0.28, 1, 0, 0);
        actor.set_transform(skew);
        actor.connect('clicked', () => this.choose(n));
        actor.connect('key-focus-in', () => {
            if (this.index !== n)
                this.choose(n, true);
        });
        this.parent.add_child(actor);
        const placeholder = new St.Icon({icon_name: 'image-x-generic-symbolic', icon_size: 48});
        preview.add_child(placeholder);
        const image = item.path ? St.TextureCache.get_default().load_file_async(
            Gio.File.new_for_path(item.path), 720, 560, 1, 1) : null;
        if (image) preview.add_child(image);
        const badge = new St.Icon({
            icon_name: 'starred-symbolic',
            icon_size: 16,
            style_class: 'wc-card-badge',
            visible: this.isFavorite(item),
        });
        preview.add_child(badge);
        const card = {actor, preview, image, placeholder, badge};
        this.cards.set(n, card);
        image?.connect('notify::content', () => {
            if (!image.content) return;
            placeholder.hide();
            this._fit(card);
        });
    }

    _fit({preview, image, placeholder, badge}) {
        const width = preview.width;
        const height = preview.height;
        placeholder.set_position((width - 48) / 2, (height - 48) / 2);
        if (badge)
            badge.set_position(Math.max(8, width - 34), 10);
        if (!image?.content || width <= 0 || height <= 0) return;
        const [ok, w, h] = image.content.get_preferred_size();
        if (!ok || !w || !h) return;
        const scale = Math.max(width / w, height / h);
        image.set_size(w * scale, h * scale);
        image.set_position((width - w * scale) / 2, (height - h * scale) / 2);
    }

    clear() {
        for (const card of this.cards.values()) {
            card.actor.destroy();
        }
        this.cards.clear();
    }

    destroy() {
        this.dead = true;
        this.clear();
    }
}
