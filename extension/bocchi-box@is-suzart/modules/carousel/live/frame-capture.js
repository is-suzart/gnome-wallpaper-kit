import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';

import {windowBuffer} from './renderer.js';

Gio._promisify(Gio.File.prototype, 'load_contents_async', 'load_contents_finish');
Gio._promisify(Gio.File.prototype, 'create_async', 'create_finish');
Gio._promisify(Gio.File.prototype, 'move_async', 'move_finish');
Gio._promisify(Gio.File.prototype, 'delete_async', 'delete_finish');
Gio._promisify(Gio.OutputStream.prototype, 'close_async', 'close_finish');
Gio._promisify(Shell.Screenshot, 'composite_to_stream');

const SAMPLE_SIZE = 48;
const PRIORITY = GLib.PRIORITY_DEFAULT;
const WAIT_MS = 2600;

function sleep(ms) {
    return new Promise(resolve => GLib.timeout_add_once(PRIORITY, ms, resolve));
}

async function rendererMatches(win, frame, cancellable) {
    try {
        const [bytes] = await Gio.File.new_for_path(`/proc/${win.get_pid()}/cmdline`)
            .load_contents_async(cancellable);
        const args = new TextDecoder().decode(bytes).split('\0');
        const properties = args.flatMap((arg, index) => arg === '--set-property' ? [args[index + 1]] : []).sort();
        return args.includes(frame.project) && args[args.indexOf('--scaling') + 1] === frame.scaling &&
            JSON.stringify(properties) === JSON.stringify(frame.propertyArgs);
    } catch {
        // A superseded renderer may exit while its PID is being checked.
        return false;
    }
}

function composite(texture, stream, x = 0, y = 0, size = -1) {
    return Shell.Screenshot.composite_to_stream(texture, x, y, size, size, 1, null, 0, 0, 1, stream);
}

async function hasSceneContent(texture, position) {
    const x = Math.floor((texture.get_width() - SAMPLE_SIZE) * position);
    const y = Math.floor((texture.get_height() - SAMPLE_SIZE) * position);
    const sample = await composite(texture, Gio.MemoryOutputStream.new_resizable(), x, y, SAMPLE_SIZE);
    const pixels = sample.get_pixels();
    const stride = sample.get_rowstride();
    const channels = sample.get_n_channels();
    let visible = 0;
    let luminance = 0;
    for (let row = 0; row < SAMPLE_SIZE; row++) {
        for (let col = 0; col < SAMPLE_SIZE; col++) {
            const i = row * stride + col * channels;
            const value = 0.2126 * pixels[i] + 0.7152 * pixels[i + 1] + 0.0722 * pixels[i + 2];
            if (value >= 12 && (channels === 3 || pixels[i + 3] >= 128)) {
                visible++;
                luminance += value;
            }
        }
    }
    // Very dark or intentionally black scenes can still use the offline fallback.
    return visible >= SAMPLE_SIZE && luminance >= SAMPLE_SIZE ** 2 * 2;
}

async function saveFrame(texture, path, cancellable) {
    const target = Gio.File.new_for_path(path);
    const temporary = target.get_parent().get_child(`.gpu-${GLib.uuid_string_random()}.png`);
    try {
        const stream = await temporary.create_async(Gio.FileCreateFlags.PRIVATE, PRIORITY, cancellable);
        try {
            await composite(texture, stream);
        } finally {
            await stream.close_async(PRIORITY, null);
        }
        try {
            await temporary.move_async(target, Gio.FileCopyFlags.NONE, PRIORITY, cancellable, null);
        } catch (error) {
            if (!error.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.EXISTS))
                throw error;
            // A concurrent capture has already published this immutable cache key.
        }
    } finally {
        await temporary.delete_async(PRIORITY, null).catch(() => {});
    }
}

export async function captureRendererFrame(tracker, monitor, frame, cancellable) {
    const deadline = GLib.get_monotonic_time() + WAIT_MS * 1000;
    let candidate = null;
    let fullSizeSince = 0;
    let accepted = 0;
    const positions = [0.5, 0.25, 0.75];
    let attempt = 0;
    while (GLib.get_monotonic_time() < deadline) {
        cancellable.set_error_if_cancelled();
        const win = tracker.windows.find(window => window.get_monitor() === monitor);
        const actor = win && tracker.isReady(win) ? win.get_compositor_private() : null;
        const buffer = actor ? windowBuffer(actor) : null;
        // GNOME 51 exposes a Meta.MultiTexture; older versions expose Cogl directly.
        const texture = buffer?.get_plane ? (buffer.is_simple() ? buffer.get_plane(0) : null) : buffer;
        if (win !== candidate) {
            candidate = win;
            fullSizeSince = 0;
            accepted = 0;
        }
        if (texture?.get_width() === frame.width && texture.get_height() === frame.height) {
            if (!fullSizeSince && await rendererMatches(win, frame, cancellable))
                fullSizeSince = GLib.get_monotonic_time();
            if (fullSizeSince && GLib.get_monotonic_time() - fullSizeSince >= 120_000) {
                const position = positions[attempt++ % positions.length];
                if (await hasSceneContent(texture, position))
                    accepted++;
                else if (attempt % positions.length === 0)
                    accepted = 0;
                if (accepted >= 2) {
                    await saveFrame(texture, frame.cachePath, cancellable);
                    return {...frame, path: frame.cachePath, preview: false};
                }
            }
        } else {
            fullSizeSince = 0;
            accepted = 0;
        }
        await sleep(75);
    }
    throw new Error('O renderizador não entregou um quadro válido a tempo.');
}
