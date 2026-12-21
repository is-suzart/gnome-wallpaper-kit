import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk';
import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

const MODULES = [
    ['enable-carousel', 'Wallpaper Carousel', 'Carrossel Super+Alt+W, transições GPU e favoritos'],
    ['enable-island', 'Bocchi Island', 'Hub central no relógio (Overview, Media, Weather, System, Settings)'],
    ['enable-audio', 'Bocchi Audio', 'Mixer por aplicativo com VU meter e troca de saída no Quick Settings'],
    ['enable-bt-battery', 'Bateria Bluetooth', 'Fast Pair Esquerdo/Direito/Case no Quick Settings e hover Glass Bento'],
    ['enable-switcher', 'Bocchi Switcher', 'Alt+Tab Glass Bento com preview ao vivo e dock elástico'],
    ['enable-osd', 'Bocchi OSD', 'Pop-ups de volume, brilho, teclado e Caps/Num Lock em vidro fosco'],
    ['enable-clipboard', 'Nandomo Clipboard', 'Histórico, fixados, emojis, kaomojis e GIFs (Super+V)'],
    ['enable-notes', 'Ryo · Notas', 'Painel lateral com vidro fosco e atalho global (Super+Shift+N)'],
    ['enable-auth', 'Bocchi Auth', 'Diálogos de senha (Polkit, Chaveiro, Wi-Fi, LUKS) em Glass Bento OKLCH'],
];

export default class BocchiBoxPrefs extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings('org.gnome.shell.extensions.bocchi-box');
        window.set_default_size(560, 520);

        const page = new Adw.PreferencesPage({
            title: 'Bocchi Box',
            icon_name: 'application-x-addon-symbolic',
        });

        const tweaksGroup = new Adw.PreferencesGroup({
            title: 'Central de Controle',
            description: 'Todas as opções detalhadas de cada módulo ficam centralizadas no Bocchi Tweaks.',
        });
        const openRow = new Adw.ActionRow({
            title: 'Abrir Bocchi Tweaks → Módulos',
            subtitle: 'Configurar clima, painel do Bluetooth, atalhos, tema OKLCH e mais',
            activatable: true,
        });
        openRow.add_suffix(new Gtk.Image({icon_name: 'adw-external-link-symbolic'}));
        openRow.connect('activated', () => {
            const tweaks = GLib.build_filenamev([GLib.get_home_dir(), '.local', 'bin', 'bocchi-tweaks']);
            if (GLib.file_test(tweaks, GLib.FileTest.IS_EXECUTABLE)) {
                Gio.Subprocess.new([tweaks, '--tab', 'modules'], Gio.SubprocessFlags.NONE);
                window.close();
            }
        });
        tweaksGroup.add(openRow);
        page.add(tweaksGroup);

        const modGroup = new Adw.PreferencesGroup({
            title: 'Módulos Ativos',
            description: 'Ligue ou desligue qualquer módulo ao vivo sem encerrar a sessão.',
        });
        for (const [key, title, subtitle] of MODULES) {
            const row = new Adw.SwitchRow({title, subtitle});
            settings.bind(key, row, 'active', Gio.SettingsBindFlags.DEFAULT);
            modGroup.add(row);
        }
        page.add(modGroup);
        window.add(page);
    }
}
