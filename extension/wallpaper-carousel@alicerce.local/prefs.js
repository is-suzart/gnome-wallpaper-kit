import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import GObject from 'gi://GObject';
import Gtk from 'gi://Gtk';
import GLib from 'gi://GLib';
import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';
import {addEnginePreferences} from './engine-prefs.js';

const configuredFolder = settings => settings.get_string('folder') ||
    GLib.get_user_special_dir(GLib.UserDirectory.DIRECTORY_PICTURES) || GLib.get_home_dir();

const TRANSITION_OPTIONS = [
    ['zoom', 'Zoom Blur (padrão)'],
    ['circular', 'Circular Grow (cursor)'],
    ['diagonal', 'Diagonal Wipe (30°)'],
    ['organic', 'Organic Burn (OKLCH)'],
];

export default class Preferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();
        window.set_default_size(660, 620);
        const page = new Adw.PreferencesPage({title: 'Wallpapers', icon_name: 'preferences-desktop-wallpaper-symbolic'});
        window.add(page);
        const source = new Adw.PreferencesGroup({title: 'Suas imagens',
            description: 'PNG, JPEG e WebP na pasta escolhida. Não inclui subpastas.'});
        page.add(source);
        const folder = new Adw.ActionRow({title: 'Pasta de wallpapers', subtitle: configuredFolder(settings)});
        const chooser = new Gtk.Button({label: 'Escolher…', valign: Gtk.Align.CENTER});
        folder.add_suffix(chooser);
        folder.activatable_widget = chooser;
        source.add(folder);
        chooser.connect('clicked', () => {
            const dialog = new Gtk.FileDialog({title: 'Pasta de wallpapers',
                initial_folder: Gio.File.new_for_path(configuredFolder(settings))});
            dialog.select_folder(window, null, (object, result) => {
                try {
                    const chosen = object.select_folder_finish(result);
                    const path = chosen.get_path();
                    if (!path) return;
                    settings.set_string('folder', path);
                    folder.subtitle = path;
                } catch (error) {
                    if (!error.matches(Gtk.DialogError, Gtk.DialogError.DISMISSED))
                        console.error(error);
                }
            });
        });
        addEnginePreferences(page, settings, window);
        const transitionGroup = new Adw.PreferencesGroup({
            title: 'Transição do wallpaper',
            description: 'Efeito GPU ao trocar o fundo (imagens estáticas e Wallpaper Engine).',
        });
        page.add(transitionGroup);
        const transitionKeys = TRANSITION_OPTIONS.map(([key]) => key);
        const transitionRow = new Adw.ComboRow({
            title: 'Estilo da transição',
            subtitle: 'Substitui o crossfade padrão do GNOME sem ghosting.',
            model: Gtk.StringList.new(TRANSITION_OPTIONS.map(([, label]) => label)),
        });
        const syncTransitionRow = () => {
            const idx = transitionKeys.indexOf(settings.get_string('transition-type'));
            const target = idx >= 0 ? idx : 0;
            if (transitionRow.selected !== target)
                transitionRow.selected = target;
        };
        syncTransitionRow();
        transitionRow.connect('notify::selected', () => {
            const key = transitionKeys[transitionRow.selected] ?? 'zoom';
            if (settings.get_string('transition-type') !== key)
                settings.set_string('transition-type', key);
        });
        const transitionSignal = settings.connect('changed::transition-type', syncTransitionRow);
        transitionGroup.add(transitionRow);
        const durationRow = new Adw.SpinRow({
            title: 'Duração (ms)',
            subtitle: 'Velocidade da animação na GPU.',
            adjustment: new Gtk.Adjustment({
                lower: 250, upper: 1400, value: settings.get_int('transition-duration'),
                step_increment: 50, page_increment: 100,
            }),
        });
        settings.bind('transition-duration', durationRow, 'value', Gio.SettingsBindFlags.DEFAULT);
        transitionGroup.add(durationRow);
        const favorites = new Adw.PreferencesGroup({title: 'Favoritos e rotação'});
        page.add(favorites);
        const randomBoot = new Adw.SwitchRow({
            title: 'Aleatório ao iniciar a sessão',
            subtitle: 'Escolhe um favorito aleatório ao entrar no GNOME.',
        });
        settings.bind('random-on-boot', randomBoot, 'active', Gio.SettingsBindFlags.DEFAULT);
        favorites.add(randomBoot);
        const autoRotate = new Adw.SwitchRow({
            title: 'Trocar automaticamente entre favoritos',
            subtitle: 'Alterna aleatoriamente entre os favoritos (adiado durante tela cheia).',
        });
        settings.bind('rotate-favorites', autoRotate, 'active', Gio.SettingsBindFlags.DEFAULT);
        favorites.add(autoRotate);
        const interval = new Adw.SpinRow({
            title: 'Intervalo (minutos)',
            adjustment: new Gtk.Adjustment({
                lower: 1, upper: 1440, value: settings.get_int('rotate-interval'),
                step_increment: 5, page_increment: 15,
            }),
        });
        settings.bind('rotate-interval', interval, 'value', Gio.SettingsBindFlags.DEFAULT);
        autoRotate.bind_property('active', interval, 'sensitive', GObject.BindingFlags.SYNC_CREATE);
        favorites.add(interval);
        const rotateNowRow = new Adw.ActionRow({
            title: 'Trocar agora',
            subtitle: 'Aplica um wallpaper aleatório entre os seus favoritos.',
        });
        const rotateNowBtn = new Gtk.Button({label: 'Sortear favorito', valign: Gtk.Align.CENTER});
        rotateNowBtn.connect('clicked', () => {
            rotateNowBtn.sensitive = false;
            Gio.DBus.session.call(
                'org.gnome.Shell', '/org/alicerce/WallpaperCarousel',
                'org.alicerce.WallpaperCarousel', 'RotateNow',
                null, null, Gio.DBusCallFlags.NONE, -1, null,
                (conn, res) => {
                    try {
                        conn.call_finish(res);
                    } catch (error) {
                        rotateNowRow.subtitle = error.message;
                    } finally {
                        rotateNowBtn.sensitive = settings.get_strv('favorites').length > 0;
                    }
                }
            );
        });
        rotateNowRow.add_suffix(rotateNowBtn);
        rotateNowRow.activatable_widget = rotateNowBtn;
        favorites.add(rotateNowRow);
        const syncFavoritesMeta = () => {
            const count = settings.get_strv('favorites').length;
            favorites.description = count === 0
                ? 'Nenhum favorito salvo · aperte F ou clique na estrela no carrossel.'
                : `${count} ${count === 1 ? 'favorito salvo' : 'favoritos salvos'} · use a aba Favoritos no carrossel.`;
            rotateNowBtn.sensitive = count > 0;
        };
        syncFavoritesMeta();
        const favSignal = settings.connect('changed::favorites', syncFavoritesMeta);
        window.connect('close-request', () => {
            settings.disconnect(favSignal);
            settings.disconnect(transitionSignal);
            return false;
        });
        const open = new Adw.PreferencesGroup({title: 'Como abrir'});
        page.add(open);
        const indicator = new Adw.SwitchRow({title: 'Mostrar ícone na barra superior',
            subtitle: 'O atalho continua funcionando sem o ícone.'});
        settings.bind('show-indicator', indicator, 'active', Gio.SettingsBindFlags.DEFAULT);
        open.add(indicator);
        const shortcut = new Adw.EntryRow({title: 'Atalho',
            text: settings.get_strv('toggle-carousel')[0] || '', show_apply_button: true});
        shortcut.add_suffix(new Gtk.Label({label: 'Ex.: <Super><Alt>w', margin_end: 12}));
        shortcut.connect('apply', () => {
            const text = shortcut.text.trim();
            const [ok, key, mods] = Gtk.accelerator_parse(text);
            if (!text || (ok && Gtk.accelerator_valid(key, mods))) {
                settings.set_strv('toggle-carousel', text ? [Gtk.accelerator_name(key, mods)] : []);
                shortcut.remove_css_class('error');
            } else shortcut.add_css_class('error');
        });
        open.add(shortcut);
        const help = new Adw.ActionRow({title: 'Navegação no carrossel',
            subtitle: 'Setas, Home/End e scroll · F favoritar · Enter aplica · Esc cancela'});
        open.add(help);
        const gdm = new Adw.PreferencesGroup({title: 'Tela de login (GDM)',
            description: 'Separada da tela de bloqueio, que já acompanha o desktop. O complemento opcional exige instalação administrativa.'});
        page.add(gdm);
        const installed = Gio.File.new_for_path('/var/lib/wallpaper-carousel/installed').query_exists(null);
        const sync = new Adw.SwitchRow({title: 'Usar o wallpaper no GDM',
            subtitle: installed ? 'A tela de login usa uma imagem estática, inclusive para wallpapers do Workshop.'
                : 'Complemento não instalado · desktop e bloqueio funcionam normalmente.',
            sensitive: installed});
        settings.bind('sync-gdm', sync, 'active', Gio.SettingsBindFlags.DEFAULT);
        gdm.add(sync);
        const info = new Adw.ActionRow({title: 'Ativação e remoção',
            subtitle: 'Veja README.md no projeto. Nenhum tema binário, PAM ou serviço será alterado automaticamente.'});
        gdm.add(info);
    }
}
