import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

const keys = ['picture-uri', 'picture-uri-dark', 'picture-options'];
const MAX_FADE_WAIT_MS = 1500;
const fadeDirectory = GLib.build_filenamev([GLib.get_user_runtime_dir(), 'wallpaper-carousel']);
const fadePath = GLib.build_filenamev([fadeDirectory, 'wallpaper-fade.json']);
let pendingFade = null;
let getFadeManager = null;

export function setWallpaperFadeManager(getManager) {
    finishWallpaperFade();
    getFadeManager = getManager;
}

function finishWallpaperFade() {
    if (!pendingFade)
        return;
    const {manager, signal, timeout} = pendingFade;
    pendingFade = null;
    manager.disconnect(signal);
    if (timeout)
        GLib.Source.remove(timeout);
    GLib.unlink(fadePath);
}

function waitForFade(uri) {
    finishWallpaperFade();
    const manager = getFadeManager?.();
    if (!manager || currentUri() === uri)
        return;

    try {
        if (GLib.mkdir_with_parents(fadeDirectory, 0o700) !== 0)
            return;
        const deadline = GLib.get_monotonic_time() + MAX_FADE_WAIT_MS * 1000;
        GLib.file_set_contents(fadePath, JSON.stringify({uri, deadline}));
    } catch (error) {
        console.warn(`Wallpaper Carousel: ${error.message}`);
        return;
    }

    const expected = Gio.File.new_for_uri(uri);
    // GNOME emits "changed" when it swaps in the decoded image and starts
    // fading out the old one. Only release the palette for the requested image.
    const signal = manager.connect('changed', () => {
        const file = manager.backgroundActor?.content?.background?._file;
        if (file?.equal(expected))
            finishWallpaperFade();
    });
    const timeout = GLib.timeout_add_once(GLib.PRIORITY_DEFAULT, MAX_FADE_WAIT_MS, () => {
        pendingFade.timeout = 0;
        finishWallpaperFade();
    });
    pendingFade = {manager, signal, timeout};
}

export function currentUri() {
    const settings = new Gio.Settings({schema_id: 'org.gnome.desktop.background'});
    const ui = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    return settings.get_string(ui.get_string('color-scheme') === 'prefer-dark'
        ? 'picture-uri-dark' : 'picture-uri');
}

export function editableBackground() {
    const settings = new Gio.Settings({schema_id: 'org.gnome.desktop.background'});
    if (!keys.every(key => settings.is_writable(key)))
        throw new Error('O wallpaper é gerenciado pelo sistema e não pode ser alterado.');
    return settings;
}

export function setBackground(settings, uri) {
    waitForFade(uri);
    settings.delay();
    settings.set_string('picture-uri', uri);
    settings.set_string('picture-uri-dark', uri);
    settings.set_string('picture-options', 'zoom');
    settings.apply();
}
