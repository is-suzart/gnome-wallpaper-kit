import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {MediaView} from './mediaView.js';
import {MprisManager} from './mpris.js';
import {OverviewView} from './overviewView.js';
import {hexToRgbaCss, PaletteWatcher} from './palette.js';
import {SettingsView} from './settingsView.js';
import {SystemService} from './systemService.js';
import {SystemView} from './systemView.js';
import {WeatherService, wmoInfo} from './weatherService.js';
import {WeatherView} from './weatherView.js';

const TABS = [
    {id: 'overview', label: 'Início', icon: 'view-grid-symbolic'},
    {id: 'media', label: 'Mídia', icon: 'audio-x-generic-symbolic'},
    {id: 'weather', label: 'Clima', icon: 'weather-clear-symbolic'},
    {id: 'system', label: 'Sistema', icon: 'utilities-system-monitor-symbolic'},
    {id: 'settings', label: 'Ajustes', icon: 'emblem-system-symbolic'},
];

const TAB_INDEX = new Map(TABS.map((t, i) => [t.id, i]));
const TAB_ANIM_MS = 230;
const TAB_OUT_MS = 150;
const SLIDE_IN_PX = 32;
const SLIDE_OUT_PX = 26;

export class BocchiIsland {
    constructor(settings, openPreferences) {
        this._settings = settings;
        this._openPreferences = openPreferences;
        this._dateMenu = Main.panel.statusArea.dateMenu;
        this._activeTab = 'overview';
        this._isOpen = false;
        this._animGen = 0;
        this._indicatorAnimating = false;
        this._indicatorIdleId = 0;
        this._tabAllocSignalId = 0;
        this._tabButtons = new Map();
        this._views = new Map();
        this._barWeather = null;
        this._barWeatherIcon = null;
        this._barWeatherLabel = null;
        this._openSignalId = 0;
        this._barSettingId = 0;

        this._paletteWatcher = new PaletteWatcher(pal => this._applyPalette(pal));
        this._palette = this._paletteWatcher.palette;

        this._mpris = new MprisManager(() => {
            this._mediaView?.update();
            this._overviewView?.updateMedia();
        });
        this._weather = new WeatherService(settings, data => {
            this._weatherView?.update(data);
            this._overviewView?.updateWeather(data);
            this._updateBarWeather(data);
        });
        this._system = new SystemService(state => {
            this._systemView?.update(state);
        });

        this._overviewView = new OverviewView({
            dateMenu: this._dateMenu,
            weather: this._weather,
            mpris: this._mpris,
            palette: this._palette,
            onSelectTab: tabId => this._setTab(tabId, true),
        });
        this._mediaView = new MediaView(this._mpris, this._palette);
        this._weatherView = new WeatherView(this._weather, this._palette);
        this._systemView = new SystemView(
            this._system,
            this._palette,
            () => this._dateMenu?.menu?.close()
        );
        this._settingsView = new SettingsView(
            this._palette,
            () => this._dateMenu?.menu?.close(),
            this._openPreferences
        );

        this._views.set('overview', this._overviewView);
        this._views.set('media', this._mediaView);
        this._views.set('weather', this._weatherView);
        this._views.set('system', this._systemView);
        this._views.set('settings', this._settingsView);

        this._mountIntoDateMenu();
        this._mountBarWeather();
        this._applyPalette(this._palette);
        this._setTab('overview', false);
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

        // Top tab bar with a sliding Material 3 active indicator pill underneath
        this._tabBarWrap = new St.Widget({
            layout_manager: new Clutter.BinLayout(),
            x_expand: true,
        });

        this._tabIndicatorLayer = new St.Widget({
            layout_manager: new Clutter.FixedLayout(),
            x_expand: true,
            y_expand: true,
            x_align: Clutter.ActorAlign.FILL,
            y_align: Clutter.ActorAlign.FILL,
            reactive: false,
        });
        this._tabIndicator = new St.Widget({
            style_class: 'bi-tab-indicator',
            reactive: false,
            visible: false,
        });
        this._tabIndicatorLayer.add_child(this._tabIndicator);
        this._tabBarWrap.add_child(this._tabIndicatorLayer);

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
            const iconPill = new St.Bin({
                style_class: 'bi-tab-pill',
                x_align: Clutter.ActorAlign.CENTER,
                y_align: Clutter.ActorAlign.CENTER,
                child: icon,
            });
            const label = new St.Label({
                text: tab.label,
                style_class: 'bi-tab-label',
                x_align: Clutter.ActorAlign.CENTER,
            });
            inner.add_child(iconPill);
            inner.add_child(label);

            const btn = new St.Button({
                style_class: 'bi-tab-btn',
                can_focus: true,
                x_expand: true,
                child: inner,
            });
            btn.connect('clicked', () => this._onTabClicked(tab));
            this._tabButtons.set(tab.id, {btn, iconPill, icon, label});
            this._tabBar.add_child(btn);
        }
        this._tabBarWrap.add_child(this._tabBar);
        this._tabAllocSignalId = this._tabBar.connect('notify::allocation', () => {
            if (!this._indicatorAnimating)
                this._scheduleIndicatorSync();
        });
        this.root.add_child(this._tabBarWrap);

        this._divider = new St.Widget({style_class: 'bi-divider', x_expand: true});
        this.root.add_child(this._divider);

        // Clipped stage container for smooth directional slide + height morph
        this._content = new St.Bin({
            style_class: 'bi-content',
            x_expand: true,
            x_align: Clutter.ActorAlign.FILL,
            y_align: Clutter.ActorAlign.START,
        });
        this._contentStage = new St.Widget({
            layout_manager: new Clutter.BinLayout(),
            x_expand: true,
            clip_to_allocation: true,
        });

        for (const view of this._views.values()) {
            view.actor.y_align = Clutter.ActorAlign.START;
            view.actor.x_align = Clutter.ActorAlign.FILL;
            this._contentStage.add_child(view.actor);
        }
        this._content.set_child(this._contentStage);
        this.root.add_child(this._content);

        menuBox.add_child(this.root);

        this._openSignalId = this._dateMenu.menu.connect('open-state-changed', (_menu, isOpen) => {
            this._isOpen = isOpen;
            if (isOpen) {
                const defaultTab = this._mpris.isPlaying() ? 'media' : 'overview';
                this._setTab(defaultTab, false);
                this._scheduleIndicatorSync();
                this._weather.refresh(false);
            } else {
                this._cancelAnimations();
                for (const view of this._views.values())
                    view.setVisible(false);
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
        this._setTab(tab.id, true);
    }

    _animationsEnabled() {
        try {
            return St.Settings.get().enable_animations !== false;
        } catch {
            return true;
        }
    }

    _scheduleIndicatorSync() {
        if (this._indicatorIdleId)
            return;
        this._indicatorIdleId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._indicatorIdleId = 0;
            this._positionTabIndicator(false);
            return GLib.SOURCE_REMOVE;
        });
    }

    _measureTabPill(tabId) {
        const refs = this._tabButtons.get(tabId);
        if (!refs?.iconPill || !this._tabBarWrap)
            return null;
        const box0 = refs.iconPill.get_allocation_box();
        const w = Math.round(box0.get_width());
        const h = Math.round(box0.get_height());
        if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0)
            return null;

        let x = 0;
        let y = 0;
        let cur = refs.iconPill;
        while (cur && cur !== this._tabBarWrap) {
            const b = cur.get_allocation_box();
            x += b.get_x();
            y += b.get_y();
            cur = cur.get_parent();
        }
        if (cur !== this._tabBarWrap || !Number.isFinite(x) || !Number.isFinite(y))
            return null;
        return {x: Math.round(x), y: Math.round(y), w, h};
    }

    _positionTabIndicator(animate) {
        if (!this._tabIndicator)
            return;
        const rect = this._measureTabPill(this._activeTab);
        if (!rect)
            return;

        this._tabIndicator.remove_all_transitions();
        if (!animate || !this._tabIndicator.visible || !this._animationsEnabled()) {
            this._indicatorAnimating = false;
            this._tabIndicator.set_position(rect.x, rect.y);
            this._tabIndicator.set_size(rect.w, rect.h);
            this._tabIndicator.visible = true;
            return;
        }

        const gen = this._animGen;
        this._indicatorAnimating = true;
        this._tabIndicator.ease({
            x: rect.x,
            y: rect.y,
            width: rect.w,
            height: rect.h,
            duration: TAB_ANIM_MS,
            mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
            onStopped: () => {
                if (this._animGen === gen)
                    this._indicatorAnimating = false;
            },
        });
    }

    _cancelAnimations() {
        this._animGen += 1;
        this._indicatorAnimating = false;
        this._tabIndicator?.remove_all_transitions();
        if (this._contentStage) {
            this._contentStage.remove_all_transitions();
            this._contentStage.height = -1;
        }
        for (const [id, view] of this._views) {
            view.actor.remove_all_transitions();
            view.actor.opacity = 255;
            view.actor.translation_x = 0;
            view.actor.visible = id === this._activeTab;
        }
    }

    _setTab(tabId, animate = false) {
        const prevId = this._activeTab;
        const changed = prevId !== tabId;
        this._activeTab = tabId;

        const prevView = this._views.get(prevId);
        const nextView = this._views.get(tabId);
        if (!nextView)
            return;

        // Update view lifecycle hooks first so incoming view has fresh content/size
        for (const [id, view] of this._views)
            view.setVisible(this._isOpen && id === tabId);

        const canAnimate = animate && changed && this._isOpen &&
            this._animationsEnabled() && prevView && this._contentStage &&
            this._contentStage.height > 0 && this._contentStage.width > 0;

        this._animGen += 1;
        const gen = this._animGen;

        if (!canAnimate) {
            if (this._contentStage) {
                this._contentStage.remove_all_transitions();
                this._contentStage.height = -1;
            }
            for (const [id, view] of this._views) {
                view.actor.remove_all_transitions();
                view.actor.opacity = 255;
                view.actor.translation_x = 0;
                view.actor.visible = id === tabId;
            }
            this._syncTabStyles(false);
            return;
        }

        const prevIdx = TAB_INDEX.get(prevId) ?? 0;
        const nextIdx = TAB_INDEX.get(tabId) ?? 0;
        const dir = nextIdx >= prevIdx ? 1 : -1;

        const stageWidth = this._contentStage.width;
        const fromHeight = this._contentStage.height;

        // Clear any prior transitions and hide unrelated tabs
        this._contentStage.remove_all_transitions();
        for (const [id, view] of this._views) {
            view.actor.remove_all_transitions();
            if (id !== prevId && id !== tabId) {
                view.actor.visible = false;
                view.actor.opacity = 255;
                view.actor.translation_x = 0;
            }
        }

        // Lock current stage height, reveal next view to measure its natural height
        this._contentStage.height = fromHeight;
        nextView.actor.visible = true;
        nextView.actor.opacity = 0;
        nextView.actor.translation_x = dir * SLIDE_IN_PX;
        this._contentStage.set_child_above_sibling(nextView.actor, null);

        const [, natHeight] = nextView.actor.get_preferred_height(stageWidth);
        const toHeight = Math.max(1, Math.round(natHeight || fromHeight));

        // Outgoing view slides slightly opposite and fades out
        prevView.actor.visible = true;
        prevView.actor.ease({
            opacity: 0,
            translation_x: -dir * SLIDE_OUT_PX,
            duration: TAB_OUT_MS,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            onStopped: () => {
                if (this._animGen === gen && this._activeTab !== prevId) {
                    prevView.actor.visible = false;
                    prevView.actor.opacity = 255;
                    prevView.actor.translation_x = 0;
                }
            },
        });

        // Incoming view slides into place and fades in
        nextView.actor.ease({
            opacity: 255,
            translation_x: 0,
            duration: TAB_ANIM_MS,
            mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
        });

        // Morph container height smoothly so popup grows/shrinks without snapping
        if (Math.abs(toHeight - fromHeight) > 1) {
            this._contentStage.ease({
                height: toHeight,
                duration: TAB_ANIM_MS,
                mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
                onStopped: () => {
                    if (this._animGen === gen)
                        this._contentStage.height = -1;
                },
            });
        } else {
            this._contentStage.height = -1;
        }

        this._syncTabStyles(true);
    }

    _syncTabStyles(animateIndicator = false) {
        const pal = this._palette;
        const activeBg = hexToRgbaCss(pal.accent, pal.light ? 0.24 : 0.22);
        if (this._tabIndicator)
            this._tabIndicator.set_style(`background-color: ${activeBg};`);
        for (const [id, refs] of this._tabButtons) {
            const active = id === this._activeTab;
            refs.icon.set_style(`color: ${active ? pal.accent : pal.muted};`);
            refs.label.set_style(`color: ${active ? pal.fg : pal.muted}; font-weight: ${active ? '700' : '500'};`);
        }
        this._positionTabIndicator(animateIndicator);
    }

    _applyPalette(palette) {
        this._palette = palette;
        if (this._divider)
            this._divider.set_style(`background-color: ${hexToRgbaCss(palette.fg, palette.light ? 0.10 : 0.08)};`);
        this._syncTabStyles(false);
        for (const view of this._views.values())
            view.applyPalette(palette);
    }

    destroy() {
        this._cancelAnimations();
        if (this._indicatorIdleId) {
            GLib.Source.remove(this._indicatorIdleId);
            this._indicatorIdleId = 0;
        }
        if (this._tabAllocSignalId && this._tabBar) {
            this._tabBar.disconnect(this._tabAllocSignalId);
            this._tabAllocSignalId = 0;
        }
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
        this._overviewView.destroy();
        const menuBox = this._dateMenu?.menu?.box;
        if (this._originalBin && menuBox && !this._originalBin.get_parent())
            menuBox.add_child(this._originalBin);

        this._mediaView.destroy();
        this._weatherView.destroy();
        this._systemView.destroy();
        this._settingsView.destroy();
        if (this.root) {
            this.root.destroy();
            this.root = null;
        }
        this._system.destroy();
        this._weather.destroy();
        this._mpris.destroy();
        this._paletteWatcher.destroy();
        this._tabButtons.clear();
        this._views.clear();
    }
}
