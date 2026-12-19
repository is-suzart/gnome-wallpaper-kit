import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk';
import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

const PANEL_MODES = [
    {id: 'icon', label: 'Só ícone (detalhes ao passar o mouse)'},
    {id: 'compact', label: 'Compacto (ícone + menor %)'},
    {id: 'split', label: 'Lados separados (E · D)'},
    {id: 'hidden', label: 'Ocultar da barra (só no Quick Settings)'},
];

export default class BocchiBtBatteryPrefs extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();
        window.set_default_size(520, 360);

        const page = new Adw.PreferencesPage({
            title: 'Bateria Bluetooth',
            icon_name: 'audio-headphones-symbolic',
        });

        const panelGroup = new Adw.PreferencesGroup({
            title: 'Barra Superior',
            description: 'Escolha como o indicador Bluetooth aparece no painel. Clique com o botão direito no ícone para abrir esta janela.',
        });

        const modeRow = new Adw.ComboRow({
            title: 'Estilo no painel',
            subtitle: 'As alterações entram em vigor na hora',
            model: Gtk.StringList.new(PANEL_MODES.map(m => m.label)),
        });
        const currentMode = settings.get_string('panel-mode');
        const idx = Math.max(0, PANEL_MODES.findIndex(m => m.id === currentMode));
        modeRow.set_selected(idx);
        modeRow.connect('notify::selected', () => {
            const chosen = PANEL_MODES[modeRow.get_selected()];
            if (chosen)
                settings.set_string('panel-mode', chosen.id);
        });
        panelGroup.add(modeRow);

        const hoverRow = new Adw.SwitchRow({
            title: 'Card detalhado ao passar o mouse',
            subtitle: 'Abre um card Glass Bento com Esquerdo, Direito e Case no hover',
        });
        settings.bind('hover-details', hoverRow, 'active', Gio.SettingsBindFlags.DEFAULT);
        panelGroup.add(hoverRow);

        page.add(panelGroup);

        const detailsGroup = new Adw.PreferencesGroup({
            title: 'Detalhes dos Fones',
        });
        const caseRow = new Adw.SwitchRow({
            title: 'Mostrar bateria da Case',
            subtitle: 'Exibe o nível da caixinha quando informado via Google Fast Pair',
        });
        settings.bind('show-case', caseRow, 'active', Gio.SettingsBindFlags.DEFAULT);
        detailsGroup.add(caseRow);

        page.add(detailsGroup);
        window.add(page);
    }
}
