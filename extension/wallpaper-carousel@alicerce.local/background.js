import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

const keys = ['picture-uri', 'picture-uri-dark', 'picture-options'];
const MAX_FADE_WAIT_MS = 2400;
const fadeDirectory = GLib.build_filenamev([GLib.get_user_runtime_dir(), 'wallpaper-carousel']);
const fadePath = GLib.build_filenamev([fadeDirectory, 'wallpaper-fade.json']);

let pendingFade = null;
let pendingActivation = null;
let getFadeManager = null;
let transitionHooks = null;

export function setWallpaperFadeManager(getManager) {
    finishWallpaperFade();
    cancelPendingActivation();
    getFadeManager = getManager;
}

export function setWallpaperTransitionHooks(hooks) {
    cancelPendingActivation();
    transitionHooks = hooks;
}

function writeFadeMarker(uri, waitMs) {
    try {
        if (GLib.mkdir_with_parents(fadeDirectory, 0o700) !== 0)
            return;
        const deadline = GLib.get_monotonic_time() + waitMs * 1000;
        GLib.file_set_contents(fadePath, JSON.stringify({uri, deadline}));
    } catch (error) {
        console.warn(`Wallpaper Carousel: ${error.message}`);
    }
}

function finishWallpaperFade() {
    if (!pendingFade)
        return;
    const {manager, signal, timeout} = pendingFade;
    pendingFade = null;
    if (signal)
        manager.disconnect(signal);
    if (timeout)
        GLib.Source.remove(timeout);
    GLib.unlink(fadePath);
}

let activationToken = 0;

function cancelPendingActivation() {
    activationToken++;
    if (!pendingActivation)
        return;
    const {timeout} = pendingActivation;
    pendingActivation = null;
    if (timeout)
        GLib.Source.remove(timeout);
    transitionHooks?.setSuppressLiveClones?.(false);
}

function flushPendingActivation() {
    if (!pendingActivation)
        return;
    const {activate, timeout} = pendingActivation;
    pendingActivation = null;
    if (timeout)
        GLib.Source.remove(timeout);
    const token = ++activationToken;
    Promise.resolve()
        .then(() => activate())
        .then(() => {
            if (token === activationToken)
                transitionHooks?.setSuppressLiveClones?.(false);
        })
        .catch(error => {
            console.warn(`Wallpaper Carousel (live): ${error.message}`);
            if (token === activationToken)
                transitionHooks?.setSuppressLiveClones?.(false, {clearStale: true});
        });
}

export function willAnimateTransition(uri) {
    return Boolean(uri && currentUri() !== uri && transitionHooks?.canAnimate?.());
}

export function holdLiveActivation(options) {
    cancelPendingActivation();
    transitionHooks?.setSuppressLiveClones?.(true, options);
}

export function releaseLiveActivation(options) {
    transitionHooks?.setSuppressLiveClones?.(false, options);
}

export function deferLiveActivation(uri, activate, {expectNewRenderer = true} = {}) {
    cancelPendingActivation();
    const duration = transitionHooks?.getDuration?.() ?? 680;
    const safetyMs = Math.min(MAX_FADE_WAIT_MS, duration + 900);
    transitionHooks?.setSuppressLiveClones?.(true, {markStale: expectNewRenderer});
    const timeout = GLib.timeout_add_once(GLib.PRIORITY_DEFAULT, safetyMs, () => {
        if (pendingActivation)
            pendingActivation.timeout = 0;
        flushPendingActivation();
    });
    pendingActivation = {uri, activate, timeout};
}

export function noteTransitionStarted(duration) {
    if (!pendingFade)
        return;
    pendingFade.awaitingTransitionEnd = true;
    const waitMs = Math.min(MAX_FADE_WAIT_MS, Math.max(400, duration + 250));
    writeFadeMarker(pendingFade.uri, waitMs);
    if (pendingFade.timeout)
        GLib.Source.remove(pendingFade.timeout);
    pendingFade.timeout = GLib.timeout_add_once(GLib.PRIORITY_DEFAULT, waitMs, () => {
        if (pendingFade)
            pendingFade.timeout = 0;
        finishWallpaperFade();
    });
}

export function noteTransitionFinished() {
    finishWallpaperFade();
    flushPendingActivation();
}

function waitForFade(uri) {
    finishWallpaperFade();
    const manager = getFadeManager?.();
    if (!manager || currentUri() === uri)
        return;

    const duration = transitionHooks?.getDuration?.() ?? 680;
    const initialWaitMs = Math.min(MAX_FADE_WAIT_MS, duration + 900);
    writeFadeMarker(uri, initialWaitMs);

    const expected = Gio.File.new_for_uri(uri);
    const signal = manager.connect('changed', () => {
        const file = manager.backgroundActor?.content?.background?._file;
        if (file?.equal(expected) && pendingFade && !pendingFade.awaitingTransitionEnd)
            finishWallpaperFade();
    });
    const timeout = GLib.timeout_add_once(GLib.PRIORITY_DEFAULT, initialWaitMs, () => {
        if (pendingFade)
            pendingFade.timeout = 0;
        finishWallpaperFade();
    });
    pendingFade = {uri, manager, signal, timeout, awaitingTransitionEnd: false};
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
