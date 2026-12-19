import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import {MAX_IMAGES, IMAGE_PATTERN} from './model.js';

Gio._promisify(Gio.File.prototype, 'enumerate_children_async', 'enumerate_children_finish');
Gio._promisify(Gio.FileEnumerator.prototype, 'next_files_async', 'next_files_finish');
Gio._promisify(Gio.FileEnumerator.prototype, 'close_async', 'close_finish');

export async function listImages(path, cancellable = null) {
    if (!path || !GLib.path_is_absolute(path))
        throw new Error('Escolha uma pasta de wallpapers nas preferências.');
    const folder = Gio.File.new_for_path(path);
    const enumerator = await folder.enumerate_children_async(
        'standard::name,standard::type,standard::is-symlink,standard::size,time::modified,time::modified-usec',
        Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, GLib.PRIORITY_DEFAULT, cancellable);
    const images = [];
    let scanned = 0;
    let truncated = false;
    try {
        while (true) {
            const infos = await enumerator.next_files_async(64, GLib.PRIORITY_DEFAULT, cancellable);
            if (!infos.length)
                break;
            for (const info of infos) {
                scanned++;
                if (info.get_file_type() === Gio.FileType.REGULAR &&
                    !info.get_is_symlink() && IMAGE_PATTERN.test(info.get_name())) {
                    const file = folder.get_child(info.get_name());
                    images.push({name: info.get_name(), uri: file.get_uri(), path: file.get_path(),
                        stamp: `${info.get_size()}:${info.get_attribute_uint64('time::modified')}:${info.get_attribute_uint32('time::modified-usec')}`});
                }
                if (images.length >= MAX_IMAGES || scanned >= 10000) {
                    truncated = true;
                    break;
                }
            }
            if (truncated)
                break;
        }
    } finally {
        await enumerator.close_async(GLib.PRIORITY_DEFAULT, null);
    }
    images.sort((a, b) => GLib.utf8_collate(a.name, b.name));
    return {images, truncated};
}
