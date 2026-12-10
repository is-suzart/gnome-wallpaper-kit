import Gio from 'gi://Gio';
Gio._promisify(Gio.Subprocess.prototype, 'communicate_utf8_async', 'communicate_utf8_finish');

export async function publishGreeter(item, cancellable) {
    const marker = Gio.File.new_for_path('/var/lib/wallpaper-carousel/installed');
    if (!marker.query_exists(null))
        throw new Error('O complemento GDM ainda não está instalado; veja as preferências.');
    if (cancellable.is_cancelled()) return;
    const helper = Gio.File.new_for_uri(import.meta.url).get_parent().get_child('prepare-greeter.js');
    const process = Gio.Subprocess.new(['gjs', '-m', helper.get_path(), item.path], Gio.SubprocessFlags.STDERR_PIPE);
    const id = cancellable.connect(() => process.force_exit());
    try {
        const [, error] = await process.communicate_utf8_async(null, cancellable);
        if (!process.get_successful()) throw new Error(error?.trim() || 'Falha preparando a imagem do login.');
    } finally {
        cancellable.disconnect(id);
    }
}
