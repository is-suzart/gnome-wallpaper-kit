import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import {loadPreview} from './images.js';
import {deferLiveActivation, editableBackground, setBackground, willAnimateTransition} from './background.js';

export async function applyWallpaper(item, cancellable, activate, options = {}) {
    const {expectNewRenderer = true, validated = false} = options;
    const file = Gio.File.new_for_path(item.path);
    // Decode before committing: a renamed/corrupt file must not blank the desktop.
    if (!validated)
        await loadPreview(file, cancellable);
    cancellable.set_error_if_cancelled();
    const settings = editableBackground();
    const uri = file.get_uri();
    if (willAnimateTransition(uri)) {
        deferLiveActivation(uri, activate, {expectNewRenderer});
        setBackground(settings, uri);
        return true;
    }
    await activate();
    setBackground(settings, uri);
    return false;
}

export function configuredFolder(settings) {
    return settings.get_string('folder') ||
        GLib.get_user_special_dir(GLib.UserDirectory.DIRECTORY_PICTURES) || '';
}
