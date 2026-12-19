import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import {editableBackground, setBackground} from './background.js';
import {publishGreeter} from './greeter.js';

Gio._promisify(Gio.Subprocess.prototype, 'communicate_utf8_async', 'communicate_utf8_finish');
Gio._promisify(Gio.DBusConnection.prototype, 'call', 'call_finish');

const command = GLib.build_filenamev([GLib.get_home_dir(), '.local', 'bin', 'wwe']);
const capture = Gio.File.new_for_uri(import.meta.url).get_parent().get_child('capture-workshop.py');
const frames = Gio.File.new_for_path(GLib.build_filenamev([GLib.get_user_data_dir(), 'wallpaper-carousel', 'frames']));

export function hasEngine() {
    return GLib.file_test(command, GLib.FileTest.IS_EXECUTABLE);
}

export function isWorkshopStill(uri) {
    return !!uri && Gio.File.new_for_uri(uri).has_prefix(frames);
}

async function run(argv, cancellable = null) {
    cancellable?.set_error_if_cancelled();
    const process = Gio.Subprocess.new(argv, Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE);
    const token = cancellable?.connect(() => process.send_signal(15));
    try {
        const [output, error] = await process.communicate_utf8_async(null, cancellable);
        if (!process.get_successful())
            throw new Error(error?.trim() || 'O Wallpaper Engine não concluiu a operação.');
        return output;
    } finally {
        if (token) cancellable.disconnect(token);
    }
}

export async function engineState(cancellable) {
    if (!hasEngine()) return {animated: false};
    return JSON.parse(await run([command, 'state'], cancellable));
}

export async function listWorkshop(cancellable) {
    const raw = await run([command, 'list', '--json'], cancellable);
    const items = JSON.parse(raw).filter(item =>
        /^\d+$/.test(item.id) && ['scene', 'video', 'web'].includes(item.type));
    const images = items.map(({id, title, preview, type}) => ({
        id, name: typeof title === 'string' && title ? title : id, path: preview, type, stamp: id,
    }));
    images.sort((a, b) => GLib.utf8_collate(a.name, b.name));
    return {images, truncated: false};
}

export async function captureWorkshop(item, cancellable, option = null) {
    const args = ['/usr/bin/python', '-B', capture.get_path(), item.id];
    if (option) args.push(option);
    const raw = await run(args, cancellable);
    return JSON.parse(raw);
}

export async function playWorkshop(item, keepProperties) {
    const args = [command, 'set', item.id];
    if (keepProperties) args.push('--keep-properties');
    await run(args);
}

export async function showStatic(item = null) {
    if (hasEngine()) await run(item ? [command, 'static', '--workshop', item.id] : [command, 'static']);
}

export async function setEngineService(active) {
    if (active) await run([command, 'claim']);
    await run(['systemctl', '--user', active ? 'start' : 'stop', 'wwe.service']);
}

export async function engineConfig() {
    return JSON.parse(await run([command, 'config']));
}

export async function saveEngineConfig(values, wallpaperId = null) {
    const args = [command, 'config'];
    if (wallpaperId) args.push('--for-wallpaper', wallpaperId);
    args.push(...Object.entries(values).map(([key, value]) => `${key}=${JSON.stringify(value)}`));
    await run(args);
}

export async function sceneOptions() {
    return JSON.parse(await run([command, 'properties', '--json']));
}

export async function refreshStill(id, settings, cancellable) {
    try {
        await Gio.DBus.session.call('org.gnome.Shell', '/org/alicerce/WallpaperCarousel',
            'org.alicerce.WallpaperCarousel', 'RefreshStill', new GLib.Variant('(s)', [id]),
            null, Gio.DBusCallFlags.NONE, -1, cancellable);
        return;
    } catch (error) {
        if (!error.matches(Gio.DBusError, Gio.DBusError.UNKNOWN_METHOD) &&
            !error.matches(Gio.DBusError, Gio.DBusError.UNKNOWN_OBJECT))
            throw error;
        // Preferences can be newer than the Shell extension until the next login.
    }
    const selected = async () => {
        const state = await engineState(cancellable);
        return settings.get_boolean('engine-enabled') && state.animated && state.current_id === id;
    };
    if (!await selected()) return;
    const image = await captureWorkshop({id}, cancellable);
    if (!await selected()) return;
    setBackground(editableBackground(), Gio.File.new_for_path(image.path).get_uri());
    if (settings.get_boolean('sync-gdm'))
        await publishGreeter(image, cancellable);
}
