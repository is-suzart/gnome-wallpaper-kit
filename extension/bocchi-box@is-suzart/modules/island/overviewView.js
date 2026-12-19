import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Pango from 'gi://Pango';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';
import {bocchiAccentCardCss, bocchiCardCss, contrastOnHex, hexToRgbaCss} from '../../palette.js';
import {bindTactileButton} from '../../bento/tactile.js';
import {wmoInfo} from './weatherService.js';

const MONTHS_PT = [
    'Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho',
    'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro',
];
const WEEKDAYS_SHORT_PT = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];
const MONTHS_SHORT_PT = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'];

function pad2(n) {
    return String(n).padStart(2, '0');
}

function formatNotifTime(datetime) {
    if (!datetime)
        return '';
    try {
        const dtSec = datetime.to_unix();
        const now = new Date();
        const nowSec = Math.floor(now.getTime() / 1000);
        const diff = Math.max(0, nowSec - dtSec);
        if (diff < 60)
            return 'agora';
        if (diff < 3600)
            return `${Math.floor(diff / 60)}m`;
        if (datetime.get_year() === now.getFullYear() &&
            datetime.get_month() === now.getMonth() + 1 &&
            datetime.get_day_of_month() === now.getDate())
            return `${pad2(datetime.get_hour())}:${pad2(datetime.get_minute())}`;
        return `${pad2(datetime.get_day_of_month())}/${pad2(datetime.get_month())}`;
    } catch {
        return '';
    }
}

function resolveNotifIcon(notif, source) {
    const gicon = notif?.gicon ?? source?.icon ?? null;
    if (gicon) {
        let symbolic = false;
        let isBitmap = false;
        if (gicon instanceof Gio.ThemedIcon) {
            const names = gicon.get_names();
            symbolic = names.some(n => n.endsWith('-symbolic'));
        } else {
            // BytesIcon / FileIcon / image data (e.g. Discord user avatars)
            isBitmap = true;
        }
        return {gicon, symbolic, isBitmap};
    }
    return {
        gicon: new Gio.ThemedIcon({name: 'preferences-system-notifications-symbolic'}),
        symbolic: true,
        isBitmap: false,
    };
}

function isRedundantAppName(appName, title) {
    if (!appName || !title)
        return true;
    const norm = s => s.toLowerCase().replace(/(-app|\.desktop)/g, '').replace(/[^a-z0-9]+/g, '');
    const a = norm(appName);
    const t = norm(title);
    if (!a || !t)
        return true;
    return a === t || t.startsWith(a) || a.startsWith(t);
}

function truncateText(text, maxLen = 68) {
    const clean = String(text || '').replace(/\s+/g, ' ').trim();
    if (clean.length <= maxLen)
        return clean;
    return `${clean.slice(0, maxLen - 1).trimEnd()}…`;
}

export class OverviewView {
    constructor({dateMenu, weather, mpris, palette, onSelectTab, onCloseMenu}) {
        this._dateMenu = dateMenu;
        this._weather = weather;
        this._mpris = mpris;
        this._palette = palette;
        this._onSelectTab = onSelectTab;
        this._onCloseMenu = onCloseMenu;

        this._visible = false;
        this._clockTimerId = 0;
        const now = new Date();
        this._viewYear = now.getFullYear();
        this._viewMonth = now.getMonth();

        this._notifSettings = new Gio.Settings({schema_id: 'org.gnome.desktop.notifications'});
        this._dndSignalId = 0;
        this._traySignals = [];
        this._sourceSignals = new Map();
        this._notifSignals = new Map();
        this._notifOrder = new WeakMap();
        this._notifSeq = 0;
        this._notifRows = [];
        this._rebuildIdleId = 0;
        this._lastStackH = 0;
        this._leftAllocId = 0;
        this._heightIdleId = 0;

        this._dayButtons = [];
        this._weekdayLabels = [];

        this.actor = new St.BoxLayout({
            style_class: 'bi-overview-bento',
            width: 636,
            x_expand: true,
        });

        this._buildLeftColumn();
        this._buildRightColumn();
        this._bindSignals();

        this._updateClock();
        this._renderCalendar();
        this.updateWeather(this._weather?.data);
        this.updateMedia();
        this._rebuildNotifications();
        this.applyPalette(this._palette);
    }

    _buildLeftColumn() {
        const left = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            style_class: 'bi-ov-left',
            width: 314,
            y_align: Clutter.ActorAlign.START,
        });
        this._leftCol = left;

        // 1. Top mini-bento row: Expressive Clock + Compact Weather
        const topRow = new St.BoxLayout({
            style_class: 'bi-ov-top-row',
            x_expand: true,
        });

        this._clockCard = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            style_class: 'bi-ov-clock-card',
            x_expand: true,
            y_align: Clutter.ActorAlign.FILL,
        });
        this._clockTime = new St.Label({
            text: '--:--',
            style_class: 'bi-ov-clock-time',
            x_align: Clutter.ActorAlign.CENTER,
        });
        this._clockDate = new St.Label({
            text: '',
            style_class: 'bi-ov-clock-date',
            x_align: Clutter.ActorAlign.CENTER,
        });
        this._clockCard.add_child(this._clockTime);
        this._clockCard.add_child(this._clockDate);
        topRow.add_child(this._clockCard);

        this._weatherCard = bindTactileButton(new St.Button({
            style_class: 'bi-ov-weather-card',
            can_focus: true,
            width: 126,
            y_align: Clutter.ActorAlign.FILL,
            accessible_name: 'Abrir aba Clima',
        }), {hoverScale: 1.02, pressScale: 0.97});
        this._weatherCard.connect('clicked', () => this._onSelectTab?.('weather'));
        const wBox = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            style_class: 'bi-ov-weather-inner',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        const wTop = new St.BoxLayout({
            style_class: 'bi-ov-weather-top',
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._weatherIcon = new St.Icon({
            icon_name: 'weather-clear-symbolic',
            icon_size: 22,
            style_class: 'bi-ov-weather-icon',
        });
        this._weatherTemp = new St.Label({
            text: '--°',
            style_class: 'bi-ov-weather-temp',
            y_align: Clutter.ActorAlign.CENTER,
        });
        wTop.add_child(this._weatherIcon);
        wTop.add_child(this._weatherTemp);
        this._weatherCond = new St.Label({
            text: 'Clima',
            style_class: 'bi-ov-weather-cond',
            x_align: Clutter.ActorAlign.CENTER,
        });
        this._weatherCond.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        wBox.add_child(wTop);
        wBox.add_child(this._weatherCond);
        this._weatherCard.set_child(wBox);
        topRow.add_child(this._weatherCard);

        left.add_child(topRow);

        // 2. Clean Material 3 Bento Calendar Card
        this._calCard = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            style_class: 'bocchi-card bi-ov-cal-card',
            x_expand: true,
        });

        const calHeader = new St.BoxLayout({
            style_class: 'bi-ov-cal-header',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._prevMonthBtn = bindTactileButton(new St.Button({
            style_class: 'bi-ov-cal-nav',
            can_focus: true,
            accessible_name: 'Mês anterior',
            child: new St.Icon({icon_name: 'go-previous-symbolic', icon_size: 14}),
        }), {hoverScale: 1.08, pressScale: 0.9});
        this._prevMonthBtn.connect('clicked', () => this._shiftMonth(-1));

        this._monthTitleBtn = new St.Button({
            style_class: 'bi-ov-cal-title-btn',
            can_focus: true,
            x_expand: true,
            accessible_name: 'Voltar para o mês atual',
        });
        this._monthTitle = new St.Label({
            text: '',
            style_class: 'bi-ov-cal-title',
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._monthTitleBtn.set_child(this._monthTitle);
        this._monthTitleBtn.connect('clicked', () => this._resetToToday());

        this._todayBtn = bindTactileButton(new St.Button({
            style_class: 'bi-ov-cal-nav',
            can_focus: true,
            accessible_name: 'Ir para hoje',
            visible: false,
            child: new St.Icon({icon_name: 'x-office-calendar-symbolic', icon_size: 13}),
        }), {hoverScale: 1.08, pressScale: 0.9});
        this._todayBtn.connect('clicked', () => this._resetToToday());

        this._nextMonthBtn = bindTactileButton(new St.Button({
            style_class: 'bi-ov-cal-nav',
            can_focus: true,
            accessible_name: 'Próximo mês',
            child: new St.Icon({icon_name: 'go-next-symbolic', icon_size: 14}),
        }), {hoverScale: 1.08, pressScale: 0.9});
        this._nextMonthBtn.connect('clicked', () => this._shiftMonth(1));

        calHeader.add_child(this._prevMonthBtn);
        calHeader.add_child(this._monthTitleBtn);
        calHeader.add_child(this._todayBtn);
        calHeader.add_child(this._nextMonthBtn);
        this._calCard.add_child(calHeader);

        // Homogeneous 7-column calendar grid (headers + 6 weeks)
        this._calGridLayout = new Clutter.GridLayout({
            column_homogeneous: true,
            row_homogeneous: false,
            column_spacing: 4,
            row_spacing: 4,
        });
        this._calGrid = new St.Widget({
            layout_manager: this._calGridLayout,
            style_class: 'bi-ov-cal-grid',
            x_expand: true,
        });

        for (let col = 0; col < 7; col++) {
            const lbl = new St.Label({
                text: WEEKDAYS_SHORT_PT[col],
                style_class: 'bi-ov-cal-weekday',
                x_align: Clutter.ActorAlign.CENTER,
                y_align: Clutter.ActorAlign.CENTER,
                x_expand: true,
            });
            this._calGridLayout.attach(lbl, col, 0, 1, 1);
            this._weekdayLabels.push(lbl);
        }

        for (let row = 0; row < 6; row++) {
            for (let col = 0; col < 7; col++) {
                const cell = new St.Label({
                    text: '',
                    style_class: 'bi-ov-cal-day',
                    x_align: Clutter.ActorAlign.CENTER,
                    y_align: Clutter.ActorAlign.CENTER,
                    x_expand: true,
                });
                const wrap = new St.Bin({
                    style_class: 'bi-ov-cal-cell',
                    x_expand: true,
                    x_align: Clutter.ActorAlign.FILL,
                    y_align: Clutter.ActorAlign.CENTER,
                    child: cell,
                });
                this._calGridLayout.attach(wrap, col, row + 1, 1, 1);
                this._dayButtons.push({wrap, cell, isToday: false, isOther: false});
            }
        }
        this._calCard.add_child(this._calGrid);
        left.add_child(this._calCard);

        // 3. Compact Now Playing Mini-Card (visible when MPRIS player active)
        this._mediaMiniCard = new St.BoxLayout({
            style_class: 'bocchi-card bi-ov-media-card',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
            visible: false,
        });
        this._mediaInfoBtn = new St.Button({
            style_class: 'bi-ov-media-info-btn',
            can_focus: true,
            x_expand: true,
            accessible_name: 'Abrir aba Mídia',
        });
        this._mediaInfoBtn.connect('clicked', () => this._onSelectTab?.('media'));
        const mediaTextCol = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            style_class: 'bi-ov-media-text',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._mediaTitle = new St.Label({text: '', style_class: 'bi-ov-media-title'});
        this._mediaTitle.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        this._mediaArtist = new St.Label({text: '', style_class: 'bi-ov-media-artist'});
        this._mediaArtist.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        mediaTextCol.add_child(this._mediaTitle);
        mediaTextCol.add_child(this._mediaArtist);
        this._mediaInfoBtn.set_child(mediaTextCol);
        this._mediaMiniCard.add_child(this._mediaInfoBtn);

        const mediaBtns = new St.BoxLayout({
            style_class: 'bi-ov-media-btns',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._mediaPrevBtn = bindTactileButton(new St.Button({
            style_class: 'bi-ov-media-btn',
            can_focus: true,
            accessible_name: 'Faixa anterior',
            child: new St.Icon({icon_name: 'media-skip-backward-symbolic', icon_size: 13}),
        }), {hoverScale: 1.07, pressScale: 0.9});
        this._mediaPrevBtn.connect('clicked', () => this._mpris?.activePlayer?.previous());

        this._mediaPlayIcon = new St.Icon({icon_name: 'media-playback-start-symbolic', icon_size: 14});
        this._mediaPlayBtn = bindTactileButton(new St.Button({
            style_class: 'bi-ov-media-play',
            can_focus: true,
            accessible_name: 'Reproduzir ou pausar',
            child: this._mediaPlayIcon,
        }), {hoverScale: 1.08, pressScale: 0.9});
        this._mediaPlayBtn.connect('clicked', () => this._mpris?.activePlayer?.playPause());

        this._mediaNextBtn = bindTactileButton(new St.Button({
            style_class: 'bi-ov-media-btn',
            can_focus: true,
            accessible_name: 'Próxima faixa',
            child: new St.Icon({icon_name: 'media-skip-forward-symbolic', icon_size: 13}),
        }), {hoverScale: 1.07, pressScale: 0.9});
        this._mediaNextBtn.connect('clicked', () => this._mpris?.activePlayer?.next());

        for (const b of [this._mediaPrevBtn, this._mediaPlayBtn, this._mediaNextBtn])
            mediaBtns.add_child(b);
        this._mediaMiniCard.add_child(mediaBtns);
        left.add_child(this._mediaMiniCard);

        this.actor.add_child(left);
    }

    _buildRightColumn() {
        this._notifCard = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            style_class: 'bocchi-card bi-ov-notif-card',
            x_expand: true,
            y_expand: false,
            y_align: Clutter.ActorAlign.FILL,
        });

        // Clean Bento header (icon + "Notificações" + count pill, hidden when empty)
        this._notifHeader = new St.BoxLayout({
            style_class: 'bi-ov-notif-header',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
            visible: false,
        });
        this._notifHeaderIcon = new St.Icon({
            icon_name: 'preferences-system-notifications-symbolic',
            icon_size: 13,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._notifHeaderTitle = new St.Label({
            text: 'Notificações',
            style_class: 'bi-ov-notif-title',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._notifCountBadge = new St.Label({
            text: '0',
            style_class: 'bi-ov-notif-count',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._notifHeader.add_child(this._notifHeaderIcon);
        this._notifHeader.add_child(this._notifHeaderTitle);
        this._notifHeader.add_child(this._notifCountBadge);
        this._notifCard.add_child(this._notifHeader);

        // Clipped stack holding our native Bocchi Bento list + Material 3 empty state,
        // strictly locked to left-column height so Bocchi Island never stretches vertically.
        this._notifStack = new St.Widget({
            layout_manager: new Clutter.BinLayout(),
            style_class: 'bi-ov-notif-body',
            x_expand: true,
            y_expand: false,
            clip_to_allocation: true,
        });

        this._notifScroll = new St.ScrollView({
            style_class: 'bi-notif-scroll',
            hscrollbar_policy: St.PolicyType.NEVER,
            vscrollbar_policy: St.PolicyType.AUTOMATIC,
            overlay_scrollbars: true,
            x_expand: true,
            y_expand: true,
        });
        this._notifList = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            style_class: 'bi-notif-list',
            x_expand: true,
        });
        this._notifScroll.set_child(this._notifList);
        this._notifStack.add_child(this._notifScroll);

        // Refined Material 3 empty state
        this._emptyBox = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            style_class: 'bi-ov-empty',
            x_expand: true,
            y_expand: true,
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._emptyBadge = new St.Bin({
            style_class: 'bi-ov-empty-badge',
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._emptyIcon = new St.Icon({
            icon_name: 'object-select-symbolic',
            icon_size: 22,
            style_class: 'bi-ov-empty-icon',
        });
        this._emptyBadge.set_child(this._emptyIcon);
        this._emptyTitle = new St.Label({
            text: 'Tudo em dia',
            style_class: 'bi-ov-empty-title',
            x_align: Clutter.ActorAlign.CENTER,
        });
        this._emptySub = new St.Label({
            text: 'Nenhuma notificação por enquanto',
            style_class: 'bi-ov-empty-sub',
            x_align: Clutter.ActorAlign.CENTER,
        });
        this._emptyBox.add_child(this._emptyBadge);
        this._emptyBox.add_child(this._emptyTitle);
        this._emptyBox.add_child(this._emptySub);
        this._notifStack.add_child(this._emptyBox);

        this._notifCard.add_child(this._notifStack);

        // Bottom Material 3 action bar: full-width "Limpar tudo" pill + DND bell toggle
        const footer = new St.BoxLayout({
            style_class: 'bi-ov-notif-footer',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });

        this._clearBtn = bindTactileButton(new St.Button({
            label: 'Limpar tudo',
            style_class: 'bocchi-pill-tonal',
            can_focus: true,
            x_expand: true,
            accessible_name: 'Limpar todas as notificações',
        }), {hoverScale: 1.02, pressScale: 0.97});
        this._clearBtn.connect('clicked', () => this._clearNotifications());

        this._dndIcon = new St.Icon({
            icon_name: 'preferences-system-notifications-symbolic',
            icon_size: 15,
        });
        this._dndBtn = bindTactileButton(new St.Button({
            style_class: 'bocchi-circle-btn',
            can_focus: true,
            accessible_name: 'Alternar Não perturbe',
            child: this._dndIcon,
        }), {hoverScale: 1.07, pressScale: 0.91});
        this._dndBtn.connect('clicked', () => {
            const showBanners = this._notifSettings.get_boolean('show-banners');
            this._notifSettings.set_boolean('show-banners', !showBanners);
        });

        footer.add_child(this._clearBtn);
        footer.add_child(this._dndBtn);
        this._notifCard.add_child(footer);

        this.actor.add_child(this._notifCard);
    }

    _bindSignals() {
        this._dndSignalId = this._notifSettings.connect(
            'changed::show-banners', () => this._scheduleNotifRebuild()
        );
        if (this._leftCol) {
            this._leftAllocId = this._leftCol.connect('notify::allocation', () => {
                if (this._heightIdleId)
                    return;
                this._heightIdleId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                    this._heightIdleId = 0;
                    this._syncNotifHeight();
                    return GLib.SOURCE_REMOVE;
                });
            });
        }

        const tray = Main.messageTray;
        if (tray) {
            this._traySignals.push(
                [tray, tray.connect('source-added', (_t, source) => {
                    this._watchSource(source);
                    this._scheduleNotifRebuild();
                })],
                [tray, tray.connect('source-removed', (_t, source) => {
                    this._unwatchSource(source);
                    this._scheduleNotifRebuild();
                })]
            );
            for (const source of tray.getSources())
                this._watchSource(source);
        }
    }

    _watchSource(source) {
        if (!source || this._sourceSignals.has(source))
            return;
        const ids = [
            source.connect('notification-added', (_s, notif) => {
                this._watchNotification(notif);
                this._scheduleNotifRebuild();
            }),
            source.connect('destroy', () => {
                this._unwatchSource(source);
                this._scheduleNotifRebuild();
            }),
        ];
        this._sourceSignals.set(source, ids);
        for (const notif of source.notifications ?? [])
            this._watchNotification(notif);
    }

    _unwatchSource(source) {
        const ids = this._sourceSignals.get(source);
        if (ids) {
            for (const id of ids) {
                try {
                    source.disconnect(id);
                } catch {
                    /* Source already disposed. */
                }
            }
            this._sourceSignals.delete(source);
        }
        for (const notif of source?.notifications ?? [])
            this._unwatchNotification(notif);
    }

    _watchNotification(notif) {
        if (!notif || this._notifSignals.has(notif))
            return;
        if (!this._notifOrder.has(notif))
            this._notifOrder.set(notif, ++this._notifSeq);
        const ids = [
            notif.connect('destroy', () => {
                this._unwatchNotification(notif);
                this._scheduleNotifRebuild();
            }),
            notif.connect('notify::title', () => this._scheduleNotifRebuild()),
            notif.connect('notify::body', () => this._scheduleNotifRebuild()),
            notif.connect('notify::datetime', () => this._scheduleNotifRebuild()),
            notif.connect('notify::urgency', () => this._scheduleNotifRebuild()),
        ];
        this._notifSignals.set(notif, ids);
    }

    _unwatchNotification(notif) {
        const ids = this._notifSignals.get(notif);
        if (!ids)
            return;
        for (const id of ids) {
            try {
                notif.disconnect(id);
            } catch {
                /* Notification already disposed. */
            }
        }
        this._notifSignals.delete(notif);
    }

    _scheduleNotifRebuild() {
        if (this._rebuildIdleId)
            return;
        this._rebuildIdleId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._rebuildIdleId = 0;
            this._rebuildNotifications();
            return GLib.SOURCE_REMOVE;
        });
    }

    _collectNotifications() {
        const tray = Main.messageTray;
        if (!tray)
            return [];
        const items = [];
        for (const source of tray.getSources()) {
            this._watchSource(source);
            for (const notif of source.notifications ?? []) {
                if (notif.forFeedback)
                    continue;
                this._watchNotification(notif);
                items.push({notif, source});
            }
        }
        items.sort((a, b) => {
            const ta = a.notif.datetime ? a.notif.datetime.to_unix() : 0;
            const tb = b.notif.datetime ? b.notif.datetime.to_unix() : 0;
            if (tb !== ta)
                return tb - ta;
            return (this._notifOrder.get(b.notif) ?? 0) - (this._notifOrder.get(a.notif) ?? 0);
        });
        return items;
    }

    _syncNotifHeight() {
        if (!this._leftCol || !this._notifStack)
            return;
        const allocH = Math.round(this._leftCol.get_allocation_box().get_height());
        let natLeftH = 0;
        if (this._leftCol.get_stage())
            [, natLeftH] = this._leftCol.get_preferred_height(314);
        const fallbackH = this._mediaMiniCard?.visible ? 444 : 382;
        const leftH = allocH > 100 ? allocH : (natLeftH > 100 ? natLeftH : fallbackH);
        const headerH = this._notifHeader?.visible ? 24 : 0;
        // 24px card padding (12+12) + 36px footer + 10px spacing above footer (+ 8px header spacing)
        const overhead = 24 + 36 + 10 + (headerH ? headerH + 8 : 0);
        const targetH = Math.max(210, Math.round(leftH - overhead));
        if (Math.abs(targetH - this._lastStackH) <= 1)
            return;
        this._lastStackH = targetH;
        this._notifStack.set_height(targetH);
        this._notifScroll.set_height(targetH);
    }

    _buildNotifRow(notif, source) {
        const pal = this._palette;
        const isCritical = notif.urgency === MessageTray.Urgency.CRITICAL;
        const canClose = !notif.resident;

        const row = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            style_class: 'bi-notif-row',
            reactive: true,
            track_hover: true,
            x_expand: true,
        });

        const mainLine = new St.BoxLayout({
            style_class: 'bi-notif-main',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });

        // Clickable body (icon badge + text column) activates the notification
        const activateBtn = new St.Button({
            style_class: 'bi-notif-hit',
            can_focus: true,
            x_expand: true,
            x_align: Clutter.ActorAlign.FILL,
            y_align: Clutter.ActorAlign.CENTER,
        });
        activateBtn.connect('clicked', () => {
            try {
                notif.activate();
            } catch {
                /* Notification may already be dismissed. */
            }
            this._onCloseMenu?.();
        });

        const hitBox = new St.BoxLayout({
            style_class: 'bi-notif-hit-box',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });

        const {gicon, symbolic, isBitmap} = resolveNotifIcon(notif, source);
        const iconActor = new St.Icon({
            gicon,
            icon_size: symbolic ? 15 : (isBitmap ? 28 : 22),
            style_class: 'bi-notif-icon',
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
        });
        const iconBox = new St.Bin({
            style_class: 'bi-notif-icon-box',
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
            clip_to_allocation: true,
            child: iconActor,
        });

        const textCol = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            style_class: 'bi-notif-text',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });

        const titleRow = new St.BoxLayout({
            style_class: 'bi-notif-title-row',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        const rawTitle = (notif.title || source?.title || 'Notificação').trim();
        const titleLbl = new St.Label({
            text: rawTitle,
            style_class: 'bi-notif-title',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        titleLbl.clutter_text.ellipsize = Pango.EllipsizeMode.END;

        const timeLbl = new St.Label({
            text: formatNotifTime(notif.datetime),
            style_class: 'bi-notif-time',
            y_align: Clutter.ActorAlign.CENTER,
        });

        titleRow.add_child(titleLbl);
        if (timeLbl.text)
            titleRow.add_child(timeLbl);
        textCol.add_child(titleRow);

        const appName = (source?.title || '').trim();
        const showApp = !isRedundantAppName(appName, rawTitle);
        const bodyBudget = showApp ? Math.max(22, 56 - appName.length - 3) : 58;
        const bodyClean = truncateText(notif.body, bodyBudget);

        let bodyLbl = null;
        if (showApp || bodyClean) {
            bodyLbl = new St.Label({
                style_class: 'bi-notif-body',
                x_expand: true,
            });
            // Disable Pango single-line ellipsize so line_wrap measures & renders
            // the exact same 1-2 lines without empty vertical slack.
            bodyLbl.clutter_text.line_wrap = true;
            bodyLbl.clutter_text.line_wrap_mode = Pango.WrapMode.WORD_CHAR;
            bodyLbl.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;

            if (showApp && bodyClean) {
                const escApp = GLib.markup_escape_text(appName, -1);
                const escBody = GLib.markup_escape_text(bodyClean, -1);
                bodyLbl.clutter_text.set_markup(
                    `<span font_weight="600">${escApp}</span> · ${escBody}`
                );
            } else if (bodyClean) {
                bodyLbl.text = bodyClean;
            } else {
                bodyLbl.text = appName;
            }
            textCol.add_child(bodyLbl);
        }

        hitBox.add_child(iconBox);
        hitBox.add_child(textCol);
        activateBtn.set_child(hitBox);
        mainLine.add_child(activateBtn);

        let closeBtn = null;
        if (canClose) {
            closeBtn = bindTactileButton(new St.Button({
                style_class: 'bi-notif-close',
                can_focus: true,
                y_align: Clutter.ActorAlign.CENTER,
                accessible_name: 'Dispensar notificação',
                child: new St.Icon({
                    icon_name: 'window-close-symbolic',
                    icon_size: 11,
                }),
            }), {hoverScale: 1.12, pressScale: 0.88});
            closeBtn.connect('clicked', () => {
                try {
                    notif.destroy(MessageTray.NotificationDestroyedReason.DISMISSED);
                } catch {
                    /* Already dismissed. */
                }
            });
            mainLine.add_child(closeBtn);
        }

        row.add_child(mainLine);

        // Optional compact tonal action pills
        const actionBtns = [];
        const actions = Array.isArray(notif.actions) ? notif.actions.slice(0, 3) : [];
        if (actions.length > 0) {
            const actionsRow = new St.BoxLayout({
                style_class: 'bi-notif-actions',
                x_expand: true,
            });
            for (const action of actions) {
                const btn = bindTactileButton(new St.Button({
                    label: action.label || 'Abrir',
                    style_class: 'bi-notif-action-pill',
                    can_focus: true,
                }), {hoverScale: 1.03, pressScale: 0.95});
                btn.connect('clicked', () => {
                    try {
                        action.activate();
                    } catch {
                        /* Action failed or notification gone. */
                    }
                    if (!notif.resident)
                        this._onCloseMenu?.();
                });
                actionsRow.add_child(btn);
                actionBtns.push(btn);
            }
            row.add_child(actionsRow);
        }

        const refs = {
            row, iconBox, iconActor, symbolic, isBitmap, isCritical,
            titleLbl, timeLbl, bodyLbl, closeBtn, actionBtns, notif,
        };
        row.connect('notify::hover', () => this._styleNotifRow(refs));
        if (closeBtn)
            closeBtn.connect('notify::hover', () => this._styleNotifClose(refs));
        if (pal)
            this._styleNotifRow(refs);

        return refs;
    }

    _styleNotifClose(refs) {
        const pal = this._palette;
        if (!pal || !refs.closeBtn)
            return;
        const hovered = refs.closeBtn.hover;
        const bg = hovered
            ? hexToRgbaCss(pal.fg, pal.light ? 0.14 : 0.13)
            : 'transparent';
        const fg = hovered ? pal.fg : hexToRgbaCss(pal.muted, 0.72);
        refs.closeBtn.set_style(`background-color: ${bg}; color: ${fg};`);
    }

    _styleNotifRow(refs) {
        const pal = this._palette;
        if (!pal)
            return;
        const hovered = refs.row.hover;
        let bg;
        let border;
        if (hovered) {
            bg = hexToRgbaCss(pal.accent, pal.light ? 0.14 : 0.13);
            border = hexToRgbaCss(pal.accent, pal.light ? 0.30 : 0.28);
        } else if (refs.isCritical) {
            bg = hexToRgbaCss(pal.accent, pal.light ? 0.11 : 0.10);
            border = hexToRgbaCss(pal.accent, pal.light ? 0.28 : 0.26);
        } else {
            bg = hexToRgbaCss(pal.fg, pal.light ? 0.05 : 0.055);
            border = 'transparent';
        }
        refs.row.set_style(`background-color: ${bg}; border: 1px solid ${border};`);

        if (refs.symbolic) {
            refs.iconBox.set_style(
                `background-color: ${hexToRgbaCss(pal.accent, pal.light ? 0.16 : 0.16)}; ` +
                'border: none;'
            );
            refs.iconActor.set_style(`color: ${pal.accent};`);
        } else if (refs.isBitmap) {
            refs.iconBox.set_style('background-color: transparent; border: none;');
            refs.iconActor.set_style('border-radius: 9px;');
        } else {
            refs.iconBox.set_style(
                `background-color: ${hexToRgbaCss(pal.fg, pal.light ? 0.08 : 0.10)}; ` +
                'border: none;'
            );
            refs.iconActor.set_style(null);
        }

        refs.titleLbl.set_style(`color: ${pal.fg};`);
        refs.timeLbl.set_style(`color: ${hexToRgbaCss(pal.muted, 0.76)};`);
        if (refs.bodyLbl)
            refs.bodyLbl.set_style(`color: ${pal.muted};`);

        this._styleNotifClose(refs);

        const pillBg = hexToRgbaCss(pal.accent, pal.light ? 0.18 : 0.18);
        const pillBorder = hexToRgbaCss(pal.accent, 0.28);
        for (const btn of refs.actionBtns) {
            btn.set_style(
                `background-color: ${pillBg}; color: ${pal.accent}; ` +
                `border: 1px solid ${pillBorder};`
            );
        }
    }

    _refreshNotifTimestamps() {
        for (const refs of this._notifRows) {
            if (refs.timeLbl)
                refs.timeLbl.text = formatNotifTime(refs.notif?.datetime);
        }
    }

    _clearNotifications() {
        const items = this._collectNotifications();
        for (const {notif} of items) {
            if (notif.resident)
                continue;
            try {
                notif.destroy(MessageTray.NotificationDestroyedReason.DISMISSED);
            } catch {
                /* Already dismissed. */
            }
        }
        this._rebuildNotifications();
    }

    _rebuildNotifications() {
        const items = this._collectNotifications();
        const realCount = items.length;
        const isEmpty = realCount === 0;
        const canClear = items.some(({notif}) => !notif.resident);
        const dnd = !this._notifSettings.get_boolean('show-banners');

        this._notifList.destroy_all_children();
        this._notifRows = [];

        for (const {notif, source} of items) {
            const refs = this._buildNotifRow(notif, source);
            this._notifRows.push(refs);
            this._notifList.add_child(refs.row);
        }

        this._notifHeader.visible = !isEmpty;
        this._notifCountBadge.text = String(realCount);

        this._emptyBox.visible = isEmpty;
        this._notifScroll.visible = !isEmpty;

        this._emptyIcon.icon_name = dnd ? 'notifications-disabled-symbolic' : 'object-select-symbolic';
        this._emptyTitle.text = dnd ? 'Não perturbe ativo' : 'Tudo em dia';
        this._emptySub.text = dnd
            ? 'Novas notificações ficarão silenciosas'
            : 'Nenhuma notificação por enquanto';

        this._clearBtn.reactive = canClear;
        this._clearBtn.can_focus = canClear;

        this._dndIcon.icon_name = dnd
            ? 'notifications-disabled-symbolic'
            : 'preferences-system-notifications-symbolic';
        this._dndBtn.accessible_name = dnd ? 'Desativar Não perturbe' : 'Ativar Não perturbe';

        this._styleNotifControls(canClear, dnd);
        this._syncNotifHeight();
    }

    _styleNotifControls(canClear, dnd) {
        const pal = this._palette;
        if (!pal) return;
        const border = hexToRgbaCss(pal.fg, pal.light ? 0.10 : 0.08);
        const clearBg = canClear
            ? hexToRgbaCss(pal.cardAlt, pal.light ? 0.92 : 0.85)
            : hexToRgbaCss(pal.fg, pal.light ? 0.07 : 0.065);
        const clearFg = canClear ? pal.fg : hexToRgbaCss(pal.muted, 0.60);
        this._clearBtn.set_style(
            `background-color: ${clearBg}; color: ${clearFg}; border: none;`
        );

        if (dnd) {
            this._dndBtn.set_style(
                `background-color: ${pal.accent}; color: ${contrastOnHex(pal.accent)}; border: none;`
            );
        } else {
            this._dndBtn.set_style(
                `background-color: ${hexToRgbaCss(pal.cardAlt, pal.light ? 0.92 : 0.85)}; ` +
                `color: ${pal.fg}; border: 1px solid ${border};`
            );
        }
    }

    _shiftMonth(delta) {
        this._viewMonth += delta;
        if (this._viewMonth < 0) {
            this._viewMonth = 11;
            this._viewYear -= 1;
        } else if (this._viewMonth > 11) {
            this._viewMonth = 0;
            this._viewYear += 1;
        }
        this._renderCalendar();
    }

    _resetToToday() {
        const now = new Date();
        this._viewYear = now.getFullYear();
        this._viewMonth = now.getMonth();
        this._renderCalendar();
    }

    _renderCalendar() {
        const now = new Date();
        const todayY = now.getFullYear();
        const todayM = now.getMonth();
        const todayD = now.getDate();

        this._monthTitle.text = `${MONTHS_PT[this._viewMonth]} ${this._viewYear}`;
        this._todayBtn.visible = this._viewYear !== todayY || this._viewMonth !== todayM;

        const firstDow = new Date(this._viewYear, this._viewMonth, 1).getDay();
        const daysInMonth = new Date(this._viewYear, this._viewMonth + 1, 0).getDate();
        const prevMonthDays = new Date(this._viewYear, this._viewMonth, 0).getDate();

        for (let i = 0; i < 42; i++) {
            const slot = this._dayButtons[i];
            let dayNum;
            let isOther = false;
            let isToday = false;

            if (i < firstDow) {
                dayNum = prevMonthDays - firstDow + i + 1;
                isOther = true;
            } else if (i >= firstDow + daysInMonth) {
                dayNum = i - (firstDow + daysInMonth) + 1;
                isOther = true;
            } else {
                dayNum = i - firstDow + 1;
                isToday = this._viewYear === todayY && this._viewMonth === todayM && dayNum === todayD;
            }

            slot.cell.text = String(dayNum);
            slot.isToday = isToday;
            slot.isOther = isOther;
        }
        this._styleCalendarCells();
    }

    _styleCalendarCells() {
        const pal = this._palette;
        if (!pal) return;
        const todayFg = contrastOnHex(pal.accent);
        const dayBg = hexToRgbaCss(pal.fg, pal.light ? 0.04 : 0.04);
        const otherFg = hexToRgbaCss(pal.muted, 0.36);

        for (const slot of this._dayButtons) {
            if (slot.isToday) {
                slot.wrap.set_style(
                    `background-color: ${pal.accent}; border-radius: 10px;`
                );
                slot.cell.set_style(`color: ${todayFg}; font-weight: 800;`);
            } else if (slot.isOther) {
                slot.wrap.set_style('background-color: transparent; border-radius: 9px;');
                slot.cell.set_style(`color: ${otherFg}; font-weight: 500;`);
            } else {
                slot.wrap.set_style(`background-color: ${dayBg}; border-radius: 9px;`);
                slot.cell.set_style(`color: ${pal.fg}; font-weight: 600;`);
            }
        }
    }

    _updateClock() {
        const now = new Date();
        this._clockTime.text = `${pad2(now.getHours())}:${pad2(now.getMinutes())}`;
        const wd = WEEKDAYS_SHORT_PT[now.getDay()];
        const mon = MONTHS_SHORT_PT[now.getMonth()];
        this._clockDate.text = `${wd}, ${now.getDate()} ${mon}`;
    }

    updateWeather(data) {
        if (!data?.current) {
            this._weatherIcon.icon_name = 'weather-clear-symbolic';
            this._weatherTemp.text = '--°';
            this._weatherCond.text = 'Clima';
            return;
        }
        const info = wmoInfo(data.current.code, data.current.isDay);
        this._weatherIcon.icon_name = info.icon;
        this._weatherTemp.text = `${data.current.temp}${data.unitSymbol || '°C'}`;
        this._weatherCond.text = info.label || 'Clima';
    }

    updateMedia() {
        const player = this._mpris?.activePlayer;
        if (!player || !player.title) {
            this._mediaMiniCard.visible = false;
            this._syncNotifHeight();
            return;
        }
        this._mediaTitle.text = player.title;
        this._mediaArtist.text = player.artist || player.identity || '';
        this._mediaArtist.visible = Boolean(this._mediaArtist.text);
        this._mediaPlayIcon.icon_name = player.status === 'Playing'
            ? 'media-playback-pause-symbolic'
            : 'media-playback-start-symbolic';
        this._mediaMiniCard.visible = true;
        this._syncNotifHeight();
    }

    setVisible(visible) {
        this._visible = visible;
        if (visible) {
            this._updateClock();
            this._resetToToday();
            this._rebuildNotifications();
            this.updateMedia();
            if (!this._clockTimerId) {
                this._clockTimerId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 15, () => {
                    this._updateClock();
                    this._refreshNotifTimestamps();
                    return GLib.SOURCE_CONTINUE;
                });
            }
        } else if (this._clockTimerId) {
            GLib.Source.remove(this._clockTimerId);
            this._clockTimerId = 0;
        }
    }

    applyPalette(palette) {
        this._palette = palette;
        const cardCss = bocchiCardCss(palette);
        this._clockCard.set_style(bocchiAccentCardCss(palette));
        this._clockTime.set_style(`color: ${palette.fg};`);
        this._clockDate.set_style(`color: ${palette.muted};`);

        this._weatherCard.set_style(cardCss);
        this._weatherIcon.set_style(`color: ${palette.accent};`);
        this._weatherTemp.set_style(`color: ${palette.fg};`);
        this._weatherCond.set_style(`color: ${palette.muted};`);

        this._calCard.set_style(cardCss);
        this._monthTitle.set_style(`color: ${palette.fg};`);
        for (const btn of [this._prevMonthBtn, this._todayBtn, this._nextMonthBtn])
            btn.set_style(`color: ${palette.muted};`);
        for (const lbl of this._weekdayLabels)
            lbl.set_style(`color: ${palette.muted};`);
        this._styleCalendarCells();

        this._mediaMiniCard.set_style(cardCss);
        this._mediaTitle.set_style(`color: ${palette.fg};`);
        this._mediaArtist.set_style(`color: ${palette.muted};`);
        for (const b of [this._mediaPrevBtn, this._mediaNextBtn])
            b.set_style(`color: ${palette.fg};`);
        this._mediaPlayBtn.set_style(
            `background-color: ${palette.accent}; color: ${contrastOnHex(palette.accent)};`
        );

        this._notifCard.set_style(cardCss);
        this._notifHeaderIcon.set_style(`color: ${palette.accent};`);
        this._notifHeaderTitle.set_style(`color: ${palette.fg};`);
        this._notifCountBadge.set_style(
            `background-color: ${hexToRgbaCss(palette.accent, palette.light ? 0.20 : 0.22)}; ` +
            `color: ${palette.accent};`
        );
        this._emptyBadge.set_style(
            `background-color: ${hexToRgbaCss(palette.accent, palette.light ? 0.16 : 0.14)}; ` +
            `border: 1px solid ${hexToRgbaCss(palette.accent, 0.22)};`
        );
        this._emptyIcon.set_style(`color: ${palette.accent};`);
        this._emptyTitle.set_style(`color: ${palette.fg};`);
        this._emptySub.set_style(`color: ${palette.muted};`);

        for (const refs of this._notifRows)
            this._styleNotifRow(refs);

        const dnd = !this._notifSettings.get_boolean('show-banners');
        const canClear = this._notifRows.some(r => !r.notif?.resident);
        this._styleNotifControls(canClear, dnd);
    }

    destroy() {
        this.setVisible(false);
        if (this._rebuildIdleId) {
            GLib.Source.remove(this._rebuildIdleId);
            this._rebuildIdleId = 0;
        }
        if (this._heightIdleId) {
            GLib.Source.remove(this._heightIdleId);
            this._heightIdleId = 0;
        }
        if (this._leftAllocId && this._leftCol) {
            this._leftCol.disconnect(this._leftAllocId);
            this._leftAllocId = 0;
        }
        if (this._dndSignalId) {
            this._notifSettings.disconnect(this._dndSignalId);
            this._dndSignalId = 0;
        }
        for (const [obj, id] of this._traySignals) {
            try {
                obj.disconnect(id);
            } catch {
                /* Already disposed. */
            }
        }
        this._traySignals = [];
        for (const source of [...this._sourceSignals.keys()])
            this._unwatchSource(source);
        for (const notif of [...this._notifSignals.keys()])
            this._unwatchNotification(notif);

        this._notifRows = [];
        this._notifSettings = null;
        this.actor?.destroy();
        this.actor = null;
    }
}
