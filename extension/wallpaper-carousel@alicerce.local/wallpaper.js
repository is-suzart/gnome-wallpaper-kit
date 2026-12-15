import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import {loadPreview} from './images.js';
import {deferLiveActivation, editableBackground, setBackground, willAnimateTransition} from './background.js';

export async function applyWallpaper(item, cancellable, activate, {expectNewRenderer = true} = {}) {
    const file = Gio.File.new_for_path(item.path);
    // Decode before committing: a renamed/corrupt file must not blank the desktop.
    await loadPreview(file, cancellable);
    if (cancellable.is_cancelled())
        return;
    const settings = editableBackground();
    const uri = file.get_uri();
    if (willAnimateTransition(uri)) {
        deferLiveActivation(uri, activate, {expectNewRenderer});
        setBackground(settings, uri);
        return;
    }
    await activate();
    setBackground(settings, uri);
}

export function configuredFolder(settings) {
    return settings.get_string('folder') ||
        GLib.get_user_special_dir(GLib.UserDirectory.DIRECTORY_PICTURES) || '';
}
