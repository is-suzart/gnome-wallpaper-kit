import GdkPixbuf from 'gi://GdkPixbuf';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

Gio._promisify(Gio.DataInputStream.prototype, 'read_line_async', 'read_line_finish_utf8');

export const IMAGE_TYPES = ['image/gif', 'image/png', 'image/jpeg', 'image/webp'];
export const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const HISTORY_IMAGE_BUDGET = 32 * 1024 * 1024;
const PINNED_IMAGE_BUDGET = 32 * 1024 * 1024;
const MAX_HISTORY = 60;
const MAX_PINS = 60;
const MAX_CACHED_GIFS = 40;
const MAX_TEXT_LENGTH = 16384;
const SENSITIVE_MIME_RE = /password|secret|sensitive|concealed|x-kde-passwordmanagerhint/i;
const EXT_TO_MIME = {
    '.gif': 'image/gif',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.webp': 'image/webp',
};

export function mimeForPath(path) {
    if (!path) return null;
    const dot = path.lastIndexOf('.');
    if (dot < 0) return null;
    return EXT_TO_MIME[path.slice(dot).toLowerCase()] ?? null;
}

export function parseSingleFileUri(uriList) {
    if (!uriList) return null;
    const lines = uriList
        .split(/\r?\n/)
        .map(line => line.trim())
        .filter(line => line && !line.startsWith('#'));
    if (lines.length !== 1 || !lines[0].startsWith('file://')) return null;
    try {
        const file = Gio.File.new_for_uri(lines[0]);
        return file.get_path() ? file : null;
    } catch {
        return null;
    }
}

function slugifyTitle(title) {
    const slug = String(title ?? '')
        .normalize('NFD')
        .replace(/\p{M}/gu, '')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 32);
    return slug || 'gif';
}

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
        this.gifHelper = null;
        this.listeners = new Set();
        this.pinDir = Gio.File.new_for_path(
            GLib.build_filenamev([GLib.get_user_data_dir(), 'nandomo-clipboard', 'favorites'])
        );
        this.gifCacheDir = Gio.File.new_for_path(
            GLib.build_filenamev([GLib.get_user_cache_dir(), 'nandomo-clipboard', 'gifs'])
        );
        this._loadPins();
    }

    cacheGif(bytes, title) {
        const raw = bytes.get_data();
        const hash = GLib.compute_checksum_for_data(GLib.ChecksumType.SHA256, raw);
        const filename = `${slugifyTitle(title)}-${hash.slice(0, 8)}.gif`;
        if (!this.gifCacheDir.query_exists(null))
            this.gifCacheDir.make_directory_with_parents(null);
        const file = this.gifCacheDir.get_child(filename);
        file.replace_contents(raw, null, false, Gio.FileCreateFlags.REPLACE_DESTINATION, null);
        this._pruneGifCache(filename);
        return file;
    }

    stopGifHelper() {
        if (!this.gifHelper) return;
        const proc = this.gifHelper;
        this.gifHelper = null;
        try {
            proc.send_signal(15);
        } catch {
            /* Already exited. */
        }
    }

    async serveGifClipboard(extensionDir, bytes, title, cancellable = null) {
        const file = this.cacheGif(bytes, title);
        this.stopGifHelper();
        if (!GLib.getenv('DISPLAY'))
            return {ok: false, file};
        const helperPath = extensionDir.get_child('copy-gif.py').get_path();
        let proc = null;
        let timeoutId = 0;
        const waiter = new Gio.Cancellable();
        const cancelToken = cancellable?.connect(() => waiter.cancel());
        try {
            proc = Gio.Subprocess.new(
                ['python3', '-B', helperPath, file.get_path()],
                Gio.SubprocessFlags.STDOUT_PIPE
            );
            this.gifHelper = proc;
            timeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 2500, () => {
                timeoutId = 0;
                waiter.cancel();
                return GLib.SOURCE_REMOVE;
            });
            const stdout = new Gio.DataInputStream({base_stream: proc.get_stdout_pipe()});
            const [line] = await stdout.read_line_async(GLib.PRIORITY_DEFAULT, waiter);
            stdout.close(null);
            const text = typeof line === 'string' ? line : (line ? new TextDecoder().decode(line) : '');
            if (text.trim() === 'READY')
                return {ok: true, file};
        } catch (error) {
            console.warn(`nandomo-clipboard: gif helper fallback: ${error?.message ?? error}`);
        } finally {
            if (timeoutId) GLib.source_remove(timeoutId);
            if (cancelToken) cancellable.disconnect(cancelToken);
        }
        if (proc && this.gifHelper === proc)
            this.stopGifHelper();
        return {ok: false, file};
    }

    _pruneGifCache(keepName) {
        try {
            const enumerator = this.gifCacheDir.enumerate_children(
                'standard::name,time::modified',
                Gio.FileQueryInfoFlags.NONE,
                null
            );
            const entries = [];
            let info;
            while ((info = enumerator.next_file(null)) !== null) {
                const name = info.get_name();
                if (!name.endsWith('.gif')) continue;
                const mtime = info.get_modification_date_time()?.to_unix() ?? 0;
                entries.push({name, mtime});
            }
            enumerator.close(null);
            if (entries.length <= MAX_CACHED_GIFS) return;
            entries.sort((a, b) => b.mtime - a.mtime);
            for (const entry of entries.slice(MAX_CACHED_GIFS)) {
                if (entry.name === keepName) continue;
                try {
                    this.gifCacheDir.get_child(entry.name).delete(null);
                } catch {
                    /* Ignore already-removed cache entry. */
                }
            }
        } catch {
            /* Cache pruning is best-effort. */
        }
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
