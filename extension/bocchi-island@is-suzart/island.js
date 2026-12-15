import Clutter from 'gi://Clutter';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {MediaView} from './mediaView.js';
import {MprisManager} from './mpris.js';
import {hexToRgbaCss, PaletteWatcher} from './palette.js';
import {SettingsView} from './settingsView.js';
import {WeatherService, wmoInfo} from './weatherService.js';
import {WeatherView} from './weatherView.js';

const TABS = [
    {id: 'overview', label: 'Overview', icon: 'view-grid-symbolic'},
    {id: 'media', label: 'Media', icon: 'audio-x-generic-symbolic'},
    {id: 'weather', label: 'Weather', icon: 'weather-clear-symbolic'},
    {id: 'settings', label: 'Settings', icon: 'emblem-system-symbolic'},
];

export class BocchiIsland {
    constructor(settings, openPreferences) {
        this._settings = settings;
        this._openPreferences = openPreferences;
        this._dateMenu = Main.panel.statusArea.dateMenu;
        this._activeTab = 'overview';
        this._isOpen = false;
        this._tabButtons = new Map();
        this._barWeather = null;
        this._barWeatherIcon = null;
        this._barWeatherLabel = null;
        this._openSignalId = 0;
        this._barSettingId = 0;

        this._paletteWatcher = new PaletteWatcher(pal => this._applyPalette(pal));
        this._palette = this._paletteWatcher.palette;

        this._mpris = new MprisManager(() => this._mediaView?.update());
        this._weather = new WeatherService(settings, data => {
            this._weatherView?.update(data);
            this._updateBarWeather(data);
        });

        this._mediaView = new MediaView(this._mpris, this._palette);
        this._weatherView = new WeatherView(this._weather, this._palette);
        this._settingsView = new SettingsView(
            this._palette,
            () => this._dateMenu?.menu?.close(),
            this._openPreferences
        );

        this._mountIntoDateMenu();
        this._mountBarWeather();
        this._applyPalette(this._palette);
        this._setTab('overview');
    }

    _mountIntoDateMenu() {
        const menuBox = this._dateMenu?.menu?.box;
        if (!menuBox) return;

        this._originalBin = menuBox.get_first_child();
        if (this._originalBin)
            menuBox.remove_child(this._originalBin);

        this.root = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            style_class: 'bi-island',
            x_expand: true,
        });

        // Dux-inspired top 5-tab bar
        this._tabBar = new St.BoxLayout({
            style_class: 'bi-tabbar',
            x_expand: true,
            x_align: Clutter.ActorAlign.FILL,
        });
        for (const tab of TABS) {
            const inner = new St.BoxLayout({
                orientation: Clutter.Orientation.VERTICAL,
                style_class: 'bi-tab-inner',
                x_align: Clutter.ActorAlign.CENTER,
                y_align: Clutter.ActorAlign.CENTER,
            });
            const icon = new St.Icon({
                icon_name: tab.icon,
                icon_size: 16,
                style_class: 'bi-tab-icon',
                x_align: Clutter.ActorAlign.CENTER,
            });
            const label = new St.Label({
                text: tab.label,
                style_class: 'bi-tab-label',
                x_align: Clutter.ActorAlign.CENTER,
            });
            const indicator = new St.Widget({
                style_class: 'bi-tab-indicator',
                x_align: Clutter.ActorAlign.CENTER,
            });
            inner.add_child(icon);
            inner.add_child(label);
            inner.add_child(indicator);

            const btn = new St.Button({
                style_class: 'bi-tab-btn',
                can_focus: true,
                x_expand: true,
                child: inner,
            });
            btn.connect('clicked', () => this._onTabClicked(tab));
            this._tabButtons.set(tab.id, {btn, icon, label, indicator});
            this._tabBar.add_child(btn);
        }
        this.root.add_child(this._tabBar);

        this._divider = new St.Widget({style_class: 'bi-divider', x_expand: true});
        this.root.add_child(this._divider);

        // Content container holding Overview (native GNOME), Media hero, and Weather
        this._content = new St.Widget({
            layout_manager: new Clutter.BinLayout(),
            style_class: 'bi-content',
            x_expand: true,
        });

        this._overviewWrap = new St.Bin({
            style_class: 'bi-overview-wrap',
            x_expand: true,
            y_expand: true,
            x_align: Clutter.ActorAlign.CENTER,
        });
        if (this._originalBin)
            this._overviewWrap.set_child(this._originalBin);

        this._content.add_child(this._overviewWrap);
        this._content.add_child(this._mediaView.actor);
        this._content.add_child(this._weatherView.actor);
        this._content.add_child(this._settingsView.actor);
        this.root.add_child(this._content);

        menuBox.add_child(this.root);

        this._openSignalId = this._dateMenu.menu.connect('open-state-changed', (_menu, isOpen) => {
            this._isOpen = isOpen;
            if (isOpen) {
                const defaultTab = this._mpris.isPlaying() ? 'media' : 'overview';
                this._setTab(defaultTab);
                this._weather.refresh(false);
            } else {
                this._mediaView.setVisible(false);
                this._weatherView.setVisible(false);
                this._settingsView.setVisible(false);
            }
        });
    }

    _mountBarWeather() {
        const panelBox = this._dateMenu?.get_first_child();
        if (!panelBox || !(panelBox instanceof St.BoxLayout))
            return;

        this._barWeather = new St.BoxLayout({
            style_class: 'bi-bar-weather',
            y_align: Clutter.ActorAlign.CENTER,
            visible: false,
        });
        this._barWeatherIcon = new St.Icon({
            icon_name: 'weather-clear-symbolic',
            icon_size: 13,
            style_class: 'bi-bar-weather-icon',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._barWeatherLabel = new St.Label({
            text: '',
            style_class: 'bi-bar-weather-label',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._barWeather.add_child(this._barWeatherIcon);
        this._barWeather.add_child(this._barWeatherLabel);

        const clock = this._dateMenu._clockDisplay;
        if (clock && clock.get_parent() === panelBox)
            panelBox.insert_child_above(this._barWeather, clock);
        else
            panelBox.add_child(this._barWeather);

        this._barSettingId = this._settings.connect('changed::show-bar-weather',
            () => this._updateBarWeather(this._weather.data));
        this._updateBarWeather(this._weather.data);
    }

    _updateBarWeather(data) {
        if (!this._barWeather) return;
        const enabled = this._settings.get_boolean('show-bar-weather');
        if (!enabled || !data?.current) {
            this._barWeather.visible = false;
            return;
        }
        const info = wmoInfo(data.current.code, data.current.isDay);
        this._barWeatherIcon.icon_name = info.icon;
        this._barWeatherLabel.text = `${data.current.temp}${data.unitSymbol || '°C'}`;
        this._barWeather.visible = true;
    }

    _onTabClicked(tab) {
        this._setTab(tab.id);
    }

    _setTab(tabId) {
        this._activeTab = tabId;
        this._overviewWrap.visible = tabId === 'overview';
        this._mediaView.actor.visible = tabId === 'media';
        this._weatherView.actor.visible = tabId === 'weather';
        this._settingsView.actor.visible = tabId === 'settings';

        this._mediaView.setVisible(this._isOpen && tabId === 'media');
        this._weatherView.setVisible(this._isOpen && tabId === 'weather');
        this._settingsView.setVisible(this._isOpen && tabId === 'settings');
        this._syncTabStyles();
    }

    _syncTabStyles() {
        const pal = this._palette;
        for (const [id, refs] of this._tabButtons) {
            const active = id === this._activeTab;
            refs.icon.set_style(`color: ${active ? pal.accent : pal.muted};`);
            refs.label.set_style(`color: ${active ? pal.fg : pal.muted}; font-weight: ${active ? '700' : '500'};`);
            refs.indicator.set_style(
                `background-color: ${active ? pal.accent : 'transparent'};`
            );
        }
    }

    _applyPalette(palette) {
        this._palette = palette;
        if (this._divider)
            this._divider.set_style(`background-color: ${hexToRgbaCss(palette.fg, palette.light ? 0.10 : 0.08)};`);
        this._syncTabStyles();
        this._mediaView.applyPalette(palette);
        this._weatherView.applyPalette(palette);
        this._settingsView.applyPalette(palette);
    }

    destroy() {
        if (this._openSignalId && this._dateMenu?.menu) {
            this._dateMenu.menu.disconnect(this._openSignalId);
            this._openSignalId = 0;
        }
        if (this._barSettingId) {
            this._settings.disconnect(this._barSettingId);
            this._barSettingId = 0;
        }
        if (this._barWeather) {
            this._barWeather.destroy();
            this._barWeather = null;
        }

        // Restore native GNOME Calendar + Notifications cleanly to dateMenu.menu.box
        const menuBox = this._dateMenu?.menu?.box;
        if (this._overviewWrap && this._originalBin) {
            this._overviewWrap.set_child(null);
            if (menuBox && !this._originalBin.get_parent())
                menuBox.add_child(this._originalBin);
        }

        this._mediaView.destroy();
        this._weatherView.destroy();
        this._settingsView.destroy();
        if (this.root) {
            this.root.destroy();
            this.root = null;
        }
        this._weather.destroy();
        this._mpris.destroy();
        this._paletteWatcher.destroy();
        this._tabButtons.clear();
    }
}
