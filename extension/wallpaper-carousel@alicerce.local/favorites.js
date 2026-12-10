import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import {listWorkshop} from './workshop.js';

Gio._promisify(Gio.File.prototype, 'query_info_async', 'query_info_finish');

export function favoriteKey(item) {
    if (!item) return null;
    if (item.id) return `workshop:${item.id}`;
    if (item.path) return `local:${item.path}`;
    return null;
}

export function getFavorites(settings) {
    return new Set(settings.get_strv('favorites'));
}

export function isFavorite(settings, item) {
    const key = favoriteKey(item);
    return !!key && getFavorites(settings).has(key);
}

export function toggleFavorite(settings, item) {
    const key = favoriteKey(item);
    if (!key) return false;
    const current = settings.get_strv('favorites');
    const exists = current.includes(key);
    const updated = exists ? current.filter(entry => entry !== key) : [...current, key];
    settings.set_strv('favorites', updated);
    return !exists;
}

export function pickRandomFavorite(items, currentKey = null) {
    if (!items.length) return null;
    if (items.length === 1) return items[0];
    const candidates = currentKey ? items.filter(item => favoriteKey(item) !== currentKey) : items;
    const pool = candidates.length ? candidates : items;
    return pool[Math.floor(Math.random() * pool.length)];
}

export async function listFavorites(settings, workshopEnabled, cancellable = null) {
    const keys = settings.get_strv('favorites');
    if (!keys.length)
        return {images: [], truncated: false};

    const localPaths = [];
    const workshopIds = new Set();
    for (const key of keys) {
        if (key.startsWith('local:'))
            localPaths.push(key.slice('local:'.length));
        else if (key.startsWith('workshop:'))
            workshopIds.add(key.slice('workshop:'.length));
    }

    const images = [];
    const seen = new Set();

    for (const path of localPaths) {
        if (!path || seen.has(`local:${path}`)) continue;
        seen.add(`local:${path}`);
        try {
            const file = Gio.File.new_for_path(path);
            const info = await file.query_info_async(
                'standard::type,standard::size,time::modified,time::modified-usec',
                Gio.FileQueryInfoFlags.NONE, GLib.PRIORITY_DEFAULT, cancellable);
            if (info.get_file_type() !== Gio.FileType.REGULAR)
                continue;
            images.push({
                name: file.get_basename(),
                uri: file.get_uri(),
                path,
                stamp: `${info.get_size()}:${info.get_attribute_uint64('time::modified')}:${info.get_attribute_uint32('time::modified-usec')}`,
            });
        } catch (error) {
            if (cancellable?.is_cancelled()) throw error;
        }
    }

    if (workshopEnabled && workshopIds.size > 0) {
        try {
            const workshop = await listWorkshop(cancellable);
            for (const item of workshop.images) {
                if (workshopIds.has(item.id) && !seen.has(`workshop:${item.id}`)) {
                    seen.add(`workshop:${item.id}`);
                    images.push(item);
                }
            }
        } catch (error) {
            if (cancellable?.is_cancelled()) throw error;
        }
    }

    images.sort((a, b) => GLib.utf8_collate(a.name, b.name));
    return {images, truncated: false};
}
