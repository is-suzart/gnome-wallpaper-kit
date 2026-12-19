// One-shot worker: decode/PNG compression never run inside the desktop Shell.
import Gio from 'gi://Gio';
import GdkPixbuf from 'gi://GdkPixbuf';
import System from 'system';

try {
    if (ARGV.length !== 1) throw new Error('Expected one local image');
    const source = Gio.File.new_for_path(ARGV[0]);
    const info = source.query_info('standard::type,standard::size', Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null);
    if (info.get_file_type() !== Gio.FileType.REGULAR || info.get_size() > 100000000)
        throw new Error('Imagem inválida ou maior que 100 MB.');
    const preview = GdkPixbuf.Pixbuf.new_from_file_at_scale(ARGV[0], 3840, 2160, true);
    const [ok, png] = preview.save_to_bufferv('png', ['compression'], ['3']);
    if (!ok) throw new Error('Não foi possível preparar a imagem do login.');
    const output = Gio.File.new_for_path('/var/lib/wallpaper-carousel/images/current.png');
    output.replace_contents(png, null, false, Gio.FileCreateFlags.REPLACE_DESTINATION, null);
    output.set_attribute_uint32('unix::mode', 0o644, Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null);
} catch (error) {
    printerr(error.message);
    System.exit(1);
}
