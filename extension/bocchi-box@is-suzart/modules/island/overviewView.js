import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Pango from 'gi://Pango';
import St from 'gi://St';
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

export class OverviewView {
    constructor({dateMenu, weather, mpris, palette, onSelectTab}) {
        this._dateMenu = dateMenu;
        this._weather = weather;
        this._mpris = mpris;
        this._palette = palette;
        this._onSelectTab = onSelectTab;

        this._visible = false;
        this._clockTimerId = 0;
        const now = new Date();
        this._viewYear = now.getFullYear();
        this._viewMonth = now.getMonth();

        this._notifSettings = new Gio.Settings({schema_id: 'org.gnome.desktop.notifications'});
        this._dndSignalId = 0;
        this._mvSignals = [];
        this._messageList = dateMenu?._messageList ?? null;
        this._origMsgParent = null;
        this._origMsgIndex = 0;
        this._origControls = null;
        this._origPlaceholder = null;
        this._origPlaceholderOpacity = 255;

        this._dayButtons = [];
        this._weekdayLabels = [];

        this.actor = new St.BoxLayout({
            style_class: 'bi-overview-bento',
            width: 636,
            x_expand: true,
        });

        this._buildLeftColumn();
        this._buildRightColumn();
        this._attachMessageList();
        this._bindSignals();

        this._updateClock();
        this._renderCalendar();
        this.updateWeather(this._weather?.data);
        this.updateMedia();
        this._syncNotificationsState();
        this.applyPalette(this._palette);
    }

    _buildLeftColumn() {
        const left = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            style_class: 'bi-ov-left',
            width: 314,
        });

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
            y_expand: true,
        });

        // Stack holding the real GNOME message list + our clean Material 3 empty state
        const stack = new St.Widget({
            layout_manager: new Clutter.BinLayout(),
            style_class: 'bi-ov-notif-body',
            x_expand: true,
            y_expand: true,
        });

        this._notifHost = new St.Bin({
            style_class: 'bi-notif-host',
            x_expand: true,
            y_expand: true,
            x_align: Clutter.ActorAlign.FILL,
            y_align: Clutter.ActorAlign.FILL,
        });
        stack.add_child(this._notifHost);

        // Refined Material 3 empty state (replaces GNOME's huge clunky bell)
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
        stack.add_child(this._emptyBox);

        this._notifCard.add_child(stack);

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

    _attachMessageList() {
        const ml = this._messageList;
        if (!ml) return;

        const parent = ml.get_parent();
        if (parent) {
            const siblings = parent.get_children();
            this._origMsgParent = parent;
            this._origMsgIndex = Math.max(0, siblings.indexOf(ml));
            parent.remove_child(ml);
        }

        // Hide stock controls ("Limpar") & oversized stock bell placeholder
        if (ml._clearButton) {
            const controls = ml._clearButton.get_parent();
            if (controls) {
                this._origControls = controls;
                controls.hide();
            }
        }
        if (ml._placeholder) {
            this._origPlaceholder = ml._placeholder;
            this._origPlaceholderOpacity = ml._placeholder.opacity;
            ml._placeholder.opacity = 0;
        }

        ml.add_style_class_name('bi-native-ml');
        ml.set_x_expand(true);
        ml.set_y_expand(true);
        this._notifHost.set_child(ml);
    }

    _bindSignals() {
        this._dndSignalId = this._notifSettings.connect(
            'changed::show-banners', () => this._syncNotificationsState()
        );
        const mv = this._messageList?._messageView;
        if (mv) {
            this._mvSignals.push(
                [mv, mv.connect('notify::empty', () => this._syncNotificationsState())],
                [mv, mv.connect('notify::can-clear', () => this._syncNotificationsState())]
            );
        }
    }

    _clearNotifications() {
        const mv = this._messageList?._messageView;
        if (mv?.clear) {
            mv.clear();
        } else if (this._messageList?._clearButton) {
            this._messageList._clearButton.emit('clicked', 1);
        }
        this._syncNotificationsState();
    }

    _syncNotificationsState() {
        const mv = this._messageList?._messageView;
        const isEmpty = mv ? Boolean(mv.empty) : true;
        const canClear = mv ? Boolean(mv.canClear) : false;
        const dnd = !this._notifSettings.get_boolean('show-banners');

        this._emptyBox.visible = isEmpty;
        if (this._messageList?._scrollView)
            this._messageList._scrollView.visible = !isEmpty;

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
            return;
        }
        this._mediaTitle.text = player.title;
        this._mediaArtist.text = player.artist || player.identity || '';
        this._mediaArtist.visible = Boolean(this._mediaArtist.text);
        this._mediaPlayIcon.icon_name = player.status === 'Playing'
            ? 'media-playback-pause-symbolic'
            : 'media-playback-start-symbolic';
        this._mediaMiniCard.visible = true;
    }

    setVisible(visible) {
        this._visible = visible;
        if (visible) {
            this._updateClock();
            this._resetToToday();
            this._syncNotificationsState();
            this.updateMedia();
            if (!this._clockTimerId) {
                this._clockTimerId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 15, () => {
                    this._updateClock();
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
        this._emptyBadge.set_style(
            `background-color: ${hexToRgbaCss(palette.accent, palette.light ? 0.16 : 0.14)}; ` +
            `border: 1px solid ${hexToRgbaCss(palette.accent, 0.22)};`
        );
        this._emptyIcon.set_style(`color: ${palette.accent};`);
        this._emptyTitle.set_style(`color: ${palette.fg};`);
        this._emptySub.set_style(`color: ${palette.muted};`);

        this._syncNotificationsState();
    }

    destroy() {
        this.setVisible(false);
        if (this._dndSignalId) {
            this._notifSettings.disconnect(this._dndSignalId);
            this._dndSignalId = 0;
        }
        for (const [obj, id] of this._mvSignals) {
            try {
                obj.disconnect(id);
            } catch {
                /* Already disposed. */
            }
        }
        this._mvSignals = [];

        // Restore native GNOME CalendarMessageList cleanly back into dateMenu
        const ml = this._messageList;
        if (ml) {
            ml.remove_style_class_name('bi-native-ml');
            if (this._origControls)
                this._origControls.show();
            if (this._origPlaceholder)
                this._origPlaceholder.opacity = this._origPlaceholderOpacity;
            if (ml._scrollView)
                ml._scrollView.show();
            if (this._notifHost && this._notifHost.get_child() === ml)
                this._notifHost.set_child(null);
            if (this._origMsgParent && !ml.get_parent()) {
                this._origMsgParent.insert_child_at_index(ml, this._origMsgIndex);
            }
        }
        this._messageList = null;
        this._origMsgParent = null;
        this._origControls = null;
        this._origPlaceholder = null;
        this._notifSettings = null;
        this.actor?.destroy();
        this.actor = null;
    }
}
