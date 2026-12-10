import Gio from 'gi://Gio';

const keys = ['picture-uri', 'picture-uri-dark', 'picture-options'];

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
    settings.delay();
    settings.set_string('picture-uri', uri);
    settings.set_string('picture-uri-dark', uri);
    settings.set_string('picture-options', 'zoom');
    settings.apply();
}
