import Adw from 'gi://Adw';
import Gdk from 'gi://Gdk';
import Gtk from 'gi://Gtk';

import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

export default class NotesPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();
        const page = new Adw.PreferencesPage({title: 'Ryo'});
        const group = new Adw.PreferencesGroup({title: 'Atalho global'});
        const row = new Adw.ActionRow({title: 'Abrir ou fechar o painel'});
        const button = new Gtk.Button({valign: Gtk.Align.CENTER});
        const reset = new Gtk.Button({
            icon_name: 'edit-undo-symbolic', tooltip_text: 'Restaurar Super+Shift+N',
            valign: Gtk.Align.CENTER,
        });
        const refresh = () => {
            const [shortcut] = settings.get_strv('open-notes');
            const [valid, key, mask] = Gtk.accelerator_parse(shortcut ?? '');
            button.label = valid && key ? Gtk.accelerator_get_label(key, mask) : 'Desativado';
        };

        refresh();
        settings.connect('changed::open-notes', refresh);
        button.connect('clicked', () => this._capture(window, settings));
        reset.connect('clicked', () => settings.reset('open-notes'));
        row.add_suffix(button);
        row.add_suffix(reset);
        row.activatable_widget = button;
        group.add(row);
        page.add(group);
        window.add(page);
    }

    _capture(window, settings) {
        const dialog = new Adw.AlertDialog({
            heading: 'Pressione o novo atalho',
            body: 'Use Super, Ctrl ou Alt junto com uma tecla. Esc cancela.',
        });
        dialog.add_response('cancel', 'Cancelar');
        dialog.add_response('disable', 'Desativar');
        dialog.close_response = 'cancel';
        dialog.connect('response', (_dialog, response) => {
            if (response === 'disable')
                settings.set_strv('open-notes', []);
        });

        const keys = new Gtk.EventControllerKey({propagation_phase: Gtk.PropagationPhase.CAPTURE});
        keys.connect('key-pressed', (_keys, key, _code, state) => {
            if (key === Gdk.KEY_Escape) {
                dialog.close();
                return true;
            }
            const mask = state & Gtk.accelerator_get_default_mod_mask();
            const modifiers = Gdk.ModifierType.SUPER_MASK | Gdk.ModifierType.CONTROL_MASK |
                Gdk.ModifierType.ALT_MASK;
            if ((mask & modifiers) && Gtk.accelerator_valid(key, mask)) {
                settings.set_strv('open-notes', [Gtk.accelerator_name(key, mask)]);
                dialog.close();
            }
            return true;
        });
        dialog.add_controller(keys);
        dialog.present(window);
    }
}
