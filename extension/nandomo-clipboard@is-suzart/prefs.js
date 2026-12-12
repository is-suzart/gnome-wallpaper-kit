import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk';
import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

export default class ClipboardPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();
        window.set_default_size(580, 520);

        const page = new Adw.PreferencesPage({
            title: 'Área de transferência',
            icon_name: 'edit-paste-symbolic',
        });
        window.add(page);

        const openGroup = new Adw.PreferencesGroup({
            title: 'Atalho e acesso',
            description: 'Super+V libera automaticamente o atalho das notificações do GNOME (que continuam em Super+M).',
        });
        page.add(openGroup);

        const currentShortcut = settings.get_strv('open-clipboard')[0] || '';
        const shortcutEntry = new Adw.EntryRow({
            title: 'Atalho para abrir o modal',
            text: currentShortcut,
            show_apply_button: true,
        });
        const presets = new Gtk.Box({spacing: 6, valign: Gtk.Align.CENTER});
        for (const [label, accel] of [['Super+V', '<Super>v'], ['Super+Shift+V', '<Super><Shift>v']]) {
            const btn = new Gtk.Button({label, css_classes: ['flat']});
            btn.connect('clicked', () => {
                shortcutEntry.text = accel;
                settings.set_strv('open-clipboard', [accel]);
                shortcutEntry.remove_css_class('error');
            });
            presets.append(btn);
        }
        shortcutEntry.add_suffix(presets);
        shortcutEntry.connect('apply', () => {
            const text = shortcutEntry.text.trim();
            const [ok, key, mods] = Gtk.accelerator_parse(text);
            if (!text || (ok && Gtk.accelerator_valid(key, mods))) {
                settings.set_strv('open-clipboard', text ? [Gtk.accelerator_name(key, mods)] : []);
                shortcutEntry.remove_css_class('error');
            } else {
                shortcutEntry.add_css_class('error');
            }
        });
        openGroup.add(shortcutEntry);

        const indicatorRow = new Adw.SwitchRow({
            title: 'Mostrar ícone na barra superior',
            subtitle: 'O atalho de teclado continua funcionando mesmo com o ícone oculto.',
        });
        settings.bind('show-indicator', indicatorRow, 'active', Gio.SettingsBindFlags.DEFAULT);
        openGroup.add(indicatorRow);

        const tipsRow = new Adw.ActionRow({
            title: 'Atalhos dentro do modal',
            subtitle: 'Ctrl+1..4 troca de aba · Enter copia o primeiro item · Esc ou clique fora fecha',
        });
        openGroup.add(tipsRow);

        const klipyGroup = new Adw.PreferencesGroup({
            title: 'GIFs do Klipy',
            description: 'A busca envia o termo digitado ao Klipy. A chave é salva nas configurações locais do GNOME.',
        });
        page.add(klipyGroup);

        const keyRow = new Adw.PasswordEntryRow({title: 'Chave de API do Klipy'});
        settings.bind('klipy-key', keyRow, 'text', Gio.SettingsBindFlags.DEFAULT);
        klipyGroup.add(keyRow);

        const gifModes = [
            ['file', 'Arquivo (.gif) — cola o GIF animado direto'],
            ['link', 'Link direto (.gif) — cola a URL do Klipy'],
        ];
        const gifModeRow = new Adw.ComboRow({
            title: 'Ao clicar em um GIF',
            model: Gtk.StringList.new(gifModes.map(([, label]) => label)),
            selected: settings.get_string('gif-copy-mode') === 'link' ? 1 : 0,
        });
        gifModeRow.connect('notify::selected', () => {
            settings.set_string('gif-copy-mode', gifModes[gifModeRow.selected][0]);
        });
        klipyGroup.add(gifModeRow);
    }
}
