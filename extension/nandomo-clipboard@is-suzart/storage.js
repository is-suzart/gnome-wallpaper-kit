import GdkPixbuf from 'gi://GdkPixbuf';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

export const IMAGE_TYPES = ['image/gif', 'image/png', 'image/jpeg', 'image/webp'];
export const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const HISTORY_IMAGE_BUDGET = 32 * 1024 * 1024;
const PINNED_IMAGE_BUDGET = 32 * 1024 * 1024;
const MAX_HISTORY = 60;
const MAX_PINS = 60;
const MAX_TEXT_LENGTH = 16384;
const SENSITIVE_MIME_RE = /password|secret|sensitive|concealed|x-kde-passwordmanagerhint/i;

export function isSensitiveMimeList(mimetypes) {
    return Array.isArray(mimetypes) && mimetypes.some(t => SENSITIVE_MIME_RE.test(t));
}

export function formatBytes(bytes) {
    if (!bytes) return '';
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function textItem(text) {
    return {
        id: `text:${text}`,
        kind: 'text',
        title: text,
        text,
    };
}

export function imageItem(mime, bytes, title) {
    const size = bytes?.get_size() ?? 0;
    if (!size || size > MAX_IMAGE_BYTES) return null;
    const raw = bytes.get_data();
    const loader = GdkPixbuf.PixbufLoader.new_with_mime_type(mime);
    let origWidth = 0;
    let origHeight = 0;
    loader.connect('size-prepared', (_, w, h) => {
        origWidth = w;
        origHeight = h;
        const scale = Math.min(1, 240 / Math.max(w, h));
        loader.set_size(Math.max(1, Math.round(w * scale)), Math.max(1, Math.round(h * scale)));
    });
    try {
        loader.write(raw);
    } finally {
        loader.close();
    }
    const thumb = loader.get_pixbuf();
    if (!thumb) return null;
    const hash = GLib.compute_checksum_for_data(GLib.ChecksumType.SHA256, raw);
    const format = mime.split('/')[1].toUpperCase();
    const defaultTitle = mime === 'image/gif' ? 'GIF' : `Imagem ${format}`;
    return {
        id: `${mime}:${hash}`,
        kind: 'image',
        mime,
        bytes,
        thumb,
        size,
        width: origWidth || thumb.get_width(),
        height: origHeight || thumb.get_height(),
        title: title || defaultTitle,
    };
}

export class ClipboardStore {
    constructor(settings) {
        this.settings = settings;
        this.history = [];
        this.pins = [];
        this.paused = false;
        this.pendingGifTitle = null;
        this.listeners = new Set();
        this.pinDir = Gio.File.new_for_path(
            GLib.build_filenamev([GLib.get_user_data_dir(), 'nandomo-clipboard', 'favorites'])
        );
        this._loadPins();
    }

    _loadPins() {
        for (const text of this.settings.get_strv('pinned')) {
            if (text?.trim()) this.pins.push(textItem(text));
        }
        for (const [id, title] of this.settings.get_value('pinned-images').deep_unpack()) {
            const [mime, hash] = id.split(':');
            if (!IMAGE_TYPES.includes(mime) || !/^[a-f0-9]{64}$/.test(hash)) continue;
            try {
                const [bytes] = this.pinDir.get_child(hash).load_bytes(null);
                const item = imageItem(mime, bytes, title);
                if (item?.id === id) this.pins.push(item);
            } catch {
                /* Ignore missing or unreadable favorite file. */
            }
        }
    }

    subscribe(fn) {
        this.listeners.add(fn);
        return () => this.listeners.delete(fn);
    }

    _notify() {
        for (const fn of this.listeners) fn();
    }

    setPaused(paused) {
        if (this.paused === paused) return;
        this.paused = paused;
        this._notify();
    }

    isPinned(item) {
        return this.pins.some(p => p.id === item.id);
    }

    rememberText(text) {
        if (!text?.trim() || text.length > MAX_TEXT_LENGTH) return false;
        return this.remember(textItem(text));
    }

    remember(item) {
        if (!item) return false;
        if (this.pins.some(p => p.id === item.id)) return false;
        let budget = HISTORY_IMAGE_BUDGET;
        this.history = [item, ...this.history.filter(p => p.id !== item.id)]
            .filter(p => {
                budget -= p.bytes?.get_size() ?? 0;
                return budget >= 0;
            })
            .slice(0, MAX_HISTORY);
        this._notify();
        return true;
    }

    togglePin(item) {
        const exists = this.isPinned(item);
        if (!exists && item.bytes) {
            const totalSize = this.pins.reduce((sum, p) => sum + (p.bytes?.get_size() ?? 0), item.bytes.get_size());
            if (totalSize > PINNED_IMAGE_BUDGET)
                return {ok: false, message: 'Limite de 32 MB de imagens fixadas atingido.'};
            try {
                if (!this.pinDir.query_exists(null))
                    this.pinDir.make_directory_with_parents(null);
                const hash = item.id.split(':')[1];
                this.pinDir.get_child(hash).replace_contents(
                    item.bytes.get_data(), null, false, Gio.FileCreateFlags.PRIVATE, null
                );
            } catch {
                return {ok: false, message: 'Não foi possível salvar a imagem fixada.'};
            }
        }

        if (exists) {
            this.pins = this.pins.filter(p => p.id !== item.id);
            this.remember(item);
        } else {
            if (this.pins.length >= MAX_PINS)
                return {ok: false, message: `Limite de ${MAX_PINS} itens fixados atingido.`};
            this.pins.unshift(item);
            this.history = this.history.filter(p => p.id !== item.id);
        }

        this._persistPins(item, exists);
        this._notify();
        return {ok: true, pinned: !exists};
    }

    remove(item) {
        const wasPinned = this.isPinned(item);
        if (wasPinned) {
            this.pins = this.pins.filter(p => p.id !== item.id);
            this._persistPins(item, true);
        } else {
            this.history = this.history.filter(p => p.id !== item.id);
        }
        this._notify();
    }

    clearHistory() {
        if (!this.history.length) return;
        this.history = [];
        this._notify();
    }

    _persistPins(item, removed) {
        this.settings.set_strv('pinned', this.pins.filter(p => p.kind === 'text').map(p => p.text));
        if (item.bytes) {
            const saved = this.pins.filter(p => p.bytes);
            this.settings.set_value('pinned-images', new GLib.Variant('a(ss)', saved.map(p => [p.id, p.title])));
            const hash = item.id.split(':')[1];
            if (removed && !saved.some(p => p.id.endsWith(`:${hash}`))) {
                try {
                    this.pinDir.get_child(hash).delete(null);
                } catch {
                    /* File already absent. */
                }
            }
        }
    }

    getRecent(key, fallback) {
        const stored = this.settings.get_strv(key);
        return stored.length ? stored : fallback;
    }

    recordRecent(key, value, limit) {
        const current = this.settings.get_strv(key);
        const next = [value, ...current.filter(v => v !== value)].slice(0, limit);
        this.settings.set_strv(key, next);
    }
}
