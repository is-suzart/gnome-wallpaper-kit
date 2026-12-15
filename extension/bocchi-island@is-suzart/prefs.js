import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk';
import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

const UNIT_OPTIONS = [
    ['celsius', 'Celsius (°C)'],
    ['fahrenheit', 'Fahrenheit (°F)'],
];

export default class BocchiIslandPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();
        window.set_default_size(560, 420);

        const page = new Adw.PreferencesPage({
            title: 'Bocchi Island',
            icon_name: 'weather-clear-symbolic',
        });
        window.add(page);

        const weatherGroup = new Adw.PreferencesGroup({
            title: 'Previsão do tempo (Open-Meteo)',
            description: 'Deixe a cidade vazia para detectar sua localização automaticamente por IP.',
        });
        page.add(weatherGroup);

        const cityRow = new Adw.EntryRow({
            title: 'Cidade',
            text: settings.get_string('weather-city') || '',
            show_apply_button: true,
        });
        cityRow.connect('apply', () => {
            settings.set_string('weather-city', cityRow.text.trim());
        });
        weatherGroup.add(cityRow);

        const unitKeys = UNIT_OPTIONS.map(([k]) => k);
        const unitRow = new Adw.ComboRow({
            title: 'Unidade de temperatura',
            model: Gtk.StringList.new(UNIT_OPTIONS.map(([, label]) => label)),
        });
        const curUnitIdx = unitKeys.indexOf(settings.get_string('weather-unit'));
        unitRow.selected = curUnitIdx >= 0 ? curUnitIdx : 0;
        unitRow.connect('notify::selected', () => {
            const key = unitKeys[unitRow.selected] ?? 'celsius';
            if (settings.get_string('weather-unit') !== key)
                settings.set_string('weather-unit', key);
        });
        weatherGroup.add(unitRow);

        const barRow = new Adw.SwitchRow({
            title: 'Mostrar temperatura na barra superior',
            subtitle: 'Exibe o ícone e a temperatura atual ao lado do relógio.',
        });
        settings.bind('show-bar-weather', barRow, 'active', Gio.SettingsBindFlags.DEFAULT);
        weatherGroup.add(barRow);

        const refreshRow = new Adw.SpinRow({
            title: 'Intervalo de atualização (minutos)',
            adjustment: new Gtk.Adjustment({
                lower: 10, upper: 180,
                value: settings.get_int('weather-refresh-minutes'),
                step_increment: 5, page_increment: 15,
            }),
        });
        settings.bind('weather-refresh-minutes', refreshRow, 'value', Gio.SettingsBindFlags.DEFAULT);
        weatherGroup.add(refreshRow);
    }
}
