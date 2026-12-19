import Cairo from 'gi://cairo';
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import St from 'gi://St';
import {TabIndicator} from '../../bento/tabIndicator.js';
import {animateSwap, bindTactileButton} from '../../bento/tactile.js';
import {bocchiAccentCardCss, bocchiCardCss, contrastOnHex, hexToRgb, hexToRgbaCss} from '../../palette.js';
import {wmoInfo} from './weatherService.js';

const WEEKDAYS_PT = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];
const MONTHS_SHORT_PT = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'];

function roundedRect(cr, x, y, w, h, r) {
    const rad = Math.min(r, w / 2, h / 2);
    cr.newSubPath();
    cr.arc(x + w - rad, y + rad, rad, -Math.PI / 2, 0);
    cr.arc(x + w - rad, y + h - rad, rad, 0, Math.PI / 2);
    cr.arc(x + rad, y + h - rad, rad, Math.PI / 2, Math.PI);
    cr.arc(x + rad, y + rad, rad, Math.PI, Math.PI * 1.5);
    cr.closePath();
}

function hhmm(iso) {
    return iso && iso.length >= 16 ? iso.slice(11, 16) : '--:--';
}

function minutesFromIso(iso, fallbackMin) {
    if (!iso || iso.length < 16) return fallbackMin;
    const h = Number.parseInt(iso.slice(11, 13), 10);
    const m = Number.parseInt(iso.slice(14, 16), 10);
    return Number.isFinite(h) && Number.isFinite(m) ? h * 60 + m : fallbackMin;
}

function dayLabel(dateStr, index) {
    if (index === 0) return 'Hoje';
    if (index === 1) return 'Amanhã';
    const [y, m, d] = dateStr.split('-').map(Number);
    const dt = new Date(y, (m || 1) - 1, d || 1);
    return WEEKDAYS_PT[dt.getDay()] ?? dateStr.slice(5);
}

function dayPhaseLabel(hour) {
    if (hour >= 5 && hour < 12) return 'Manhã';
    if (hour >= 12 && hour < 18) return 'Tarde';
    return 'Noite';
}

export class WeatherView {
    constructor(service, palette) {
        this._service = service;
        this._palette = palette;
        this._mode = 'daily';
        this._clockTimerId = 0;

        this.actor = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            style_class: 'bi-weather-root',
            width: 636,
        });

        // 1. Top Current Conditions Card (Dux Shell hero)
        this._heroCard = new St.BoxLayout({
            style_class: 'bi-weather-hero',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });

        const leftHero = new St.BoxLayout({
            style_class: 'bi-weather-hero-left',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._mainIcon = new St.Icon({
            icon_name: 'weather-clear-symbolic',
            icon_size: 48,
            style_class: 'bi-weather-main-icon',
        });
        leftHero.add_child(this._mainIcon);

        const tempCol = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            style_class: 'bi-weather-temp-col',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._tempLabel = new St.Label({text: '--°C', style_class: 'bi-weather-temp'});
        this._condLabel = new St.Label({text: 'Carregando previsão…', style_class: 'bi-weather-cond'});
        this._feelsLabel = new St.Label({text: '', style_class: 'bi-weather-meta'});
        this._cityLabel = new St.Label({text: '', style_class: 'bi-weather-city'});
        for (const l of [this._tempLabel, this._condLabel, this._feelsLabel, this._cityLabel])
            tempCol.add_child(l);
        leftHero.add_child(tempCol);
        this._heroCard.add_child(leftHero);

        // Right 2x3 metrics grid
        const metricsCol = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            style_class: 'bi-weather-metrics',
            y_align: Clutter.ActorAlign.CENTER,
        });
        const row1 = new St.BoxLayout({style_class: 'bi-weather-metrics-row'});
        const row2 = new St.BoxLayout({style_class: 'bi-weather-metrics-row'});
        this._mHumidity = this._makeMetric('weather-showers-scattered-symbolic', 'Umidade', '--%');
        this._mWind = this._makeMetric('weather-windy-symbolic', 'Vento', '-- km/h');
        this._mPressure = this._makeMetric('speedometer-symbolic', 'Pressão', '-- hPa');
        this._mPrecip = this._makeMetric('weather-showers-symbolic', 'Chuva', '--%');
        this._mSunrise = this._makeMetric('daytime-sunrise-symbolic', 'Nascer', '--:--');
        this._mSunset = this._makeMetric('daytime-sunset-symbolic', 'Pôr', '--:--');

        for (const m of [this._mHumidity, this._mWind, this._mPressure]) row1.add_child(m.box);
        for (const m of [this._mPrecip, this._mSunrise, this._mSunset]) row2.add_child(m.box);
        metricsCol.add_child(row1);
        metricsCol.add_child(row2);
        this._heroCard.add_child(metricsCol);
        this.actor.add_child(this._heroCard);

        // 2. Middle Row: Compact Date/Clock + Solar/Lunar Horizon Arc (Dux Shell signature)
        const midRow = new St.BoxLayout({
            style_class: 'bi-weather-mid-row',
            x_expand: true,
        });

        this._dateCard = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            style_class: 'bi-weather-date-card',
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._dateLine = new St.Label({text: '---- - -- - --', style_class: 'bi-weather-date-str',
            x_align: Clutter.ActorAlign.CENTER});
        this._timeLine = new St.Label({text: '--:--', style_class: 'bi-weather-time-str',
            x_align: Clutter.ActorAlign.CENTER});
        this._phaseLine = new St.Label({text: 'Dia', style_class: 'bi-weather-phase-str',
            x_align: Clutter.ActorAlign.CENTER});
        this._dateCard.add_child(this._dateLine);
        this._dateCard.add_child(this._timeLine);
        this._dateCard.add_child(this._phaseLine);
        midRow.add_child(this._dateCard);

        this._solarCanvas = new St.DrawingArea({
            width: 448,
            height: 78,
            x_expand: true,
            style_class: 'bi-weather-solar',
        });
        this._solarCanvas.connect('repaint', area => this._drawSolarArc(area));
        midRow.add_child(this._solarCanvas);
        this.actor.add_child(midRow);

        // 3. Bottom Forecast Toggle Bar (sliding capsule indicator) + 7 Cards
        const toggleRow = new St.BoxLayout({
            style_class: 'bi-weather-toggle-row',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._modeTrack = new St.Bin({style_class: 'bi-weather-seg-track'});
        const modeRow = new St.BoxLayout({style_class: 'bi-weather-seg-row'});
        this._dailyBtn = bindTactileButton(
            new St.Button({label: 'Diário', style_class: 'bi-weather-pill', can_focus: true}),
            {hoverScale: 1.03, pressScale: 0.96}
        );
        this._hourlyBtn = bindTactileButton(
            new St.Button({label: 'Por hora', style_class: 'bi-weather-pill', can_focus: true}),
            {hoverScale: 1.03, pressScale: 0.96}
        );
        this._dailyBtn.connect('clicked', () => this._setMode('daily'));
        this._hourlyBtn.connect('clicked', () => this._setMode('hourly'));
        modeRow.add_child(this._dailyBtn);
        modeRow.add_child(this._hourlyBtn);
        this._modeIndicator = new TabIndicator(modeRow);
        this._modeTrack.set_child(this._modeIndicator.actor);

        const spacer = new St.Widget({x_expand: true});
        this._refreshBtn = bindTactileButton(new St.Button({
            style_class: 'bi-weather-refresh',
            can_focus: true,
            accessible_name: 'Atualizar previsão',
            child: new St.Icon({icon_name: 'view-refresh-symbolic', icon_size: 14}),
        }), {hoverScale: 1.08, pressScale: 0.90});
        this._refreshBtn.connect('clicked', () => this._service.refresh(true));

        toggleRow.add_child(this._modeTrack);
        toggleRow.add_child(spacer);
        toggleRow.add_child(this._refreshBtn);
        this.actor.add_child(toggleRow);

        this._cardsRow = new St.BoxLayout({
            style_class: 'bi-weather-cards-row',
            x_expand: true,
        });
        this.actor.add_child(this._cardsRow);

        this._syncClock();
        this.applyPalette(palette);
        this.update(service.data);
    }

    _makeMetric(iconName, title, value) {
        const box = new St.BoxLayout({style_class: 'bi-weather-metric', y_align: Clutter.ActorAlign.CENTER});
        const icon = new St.Icon({icon_name: iconName, icon_size: 14, style_class: 'bi-weather-metric-icon'});
        const col = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL});
        const label = new St.Label({text: title, style_class: 'bi-weather-metric-label'});
        const val = new St.Label({text: value, style_class: 'bi-weather-metric-val'});
        col.add_child(label);
        col.add_child(val);
        box.add_child(icon);
        box.add_child(col);
        return {box, val, icon};
    }

    _setMode(mode) {
        if (this._mode === mode) return;
        const dir = mode === 'hourly' ? 1 : -1;
        this._mode = mode;
        this._styleModeButtons(true);
        this._rebuildCards();
        animateSwap(this._cardsRow, dir, {distance: 16, duration: 190});
    }

    _styleModeButtons(animate = false) {
        const pal = this._palette;
        const activeStyle = `background-color: transparent; color: ${contrastOnHex(pal.accent)}; font-weight: 700;`;
        const idleStyle = `background-color: transparent; color: ${pal.muted}; font-weight: 600;`;
        this._dailyBtn.set_style(this._mode === 'daily' ? activeStyle : idleStyle);
        this._hourlyBtn.set_style(this._mode === 'hourly' ? activeStyle : idleStyle);
        this._modeTrack?.set_style(bocchiCardCss(pal));
        this._modeIndicator?.setColor(pal.accent);
        const activeBtn = this._mode === 'daily' ? this._dailyBtn : this._hourlyBtn;
        this._modeIndicator?.select(activeBtn, animate);
    }

    applyPalette(palette) {
        this._palette = palette;
        const cardCss = bocchiCardCss(palette);
        this._heroCard.set_style(cardCss);
        this._dateCard.set_style(cardCss);
        this._refreshBtn?.set_style(`${cardCss} color: ${palette.fg};`);
        this._mainIcon.set_style(`color: ${palette.accent};`);
        this._phaseLine.set_style(`color: ${palette.accent};`);
        this._styleModeButtons(false);
        this._rebuildCards();
        this._solarCanvas.queue_repaint();
    }

    setVisible(visible) {
        if (visible) {
            this._syncClock();
            this._solarCanvas.queue_repaint();
            this._modeIndicator?.syncAfterLayout();
            if (!this._clockTimerId) {
                this._clockTimerId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 30, () => {
                    this._syncClock();
                    this._solarCanvas.queue_repaint();
                    return GLib.SOURCE_CONTINUE;
                });
            }
        } else if (this._clockTimerId) {
            GLib.Source.remove(this._clockTimerId);
            this._clockTimerId = 0;
        }
    }

    _syncClock() {
        const now = new Date();
        const pad = n => String(n).padStart(2, '0');
        const wd = WEEKDAYS_PT[now.getDay()];
        const mon = MONTHS_SHORT_PT[now.getMonth()];
        this._dateLine.text = `${wd}, ${now.getDate()} ${mon}`;
        this._timeLine.text = `${pad(now.getHours())}:${pad(now.getMinutes())}`;
        this._phaseLine.text = dayPhaseLabel(now.getHours());
    }

    update(data) {
        if (!data) {
            this._condLabel.text = this._service.loading
                ? 'Atualizando previsão…'
                : (this._service.error || 'Sem dados de clima');
            this._feelsLabel.text = this._service.error ? 'Clique em atualizar ou defina a cidade' : '';
            this._rebuildCards();
            return;
        }

        const c = data.current;
        const info = wmoInfo(c.code, c.isDay);
        const unit = data.unitSymbol || '°C';
        this._mainIcon.icon_name = info.icon;
        this._tempLabel.text = `${c.temp}${unit}`;
        this._condLabel.text = info.label;
        this._feelsLabel.text = `Sensação de ${c.feelsLike}${unit}`;
        this._cityLabel.text = data.country ? `${data.city}, ${data.country}` : data.city;

        this._mHumidity.val.text = `${c.humidity}%`;
        this._mWind.val.text = `${c.wind} km/h`;
        this._mPressure.val.text = `${c.pressure} hPa`;
        this._mPrecip.val.text = `${c.rainProb}%`;
        this._mSunrise.val.text = hhmm(c.sunrise);
        this._mSunset.val.text = hhmm(c.sunset);

        this._rebuildCards();
        this._solarCanvas.queue_repaint();
    }

    _rebuildCards() {
        this._cardsRow.destroy_all_children();
        const data = this._service.data;
        if (!data) return;

        const pal = this._palette;
        const normalCss = bocchiCardCss(pal);
        const activeCss = bocchiAccentCardCss(pal);

        if (this._mode === 'daily') {
            data.daily.slice(0, 7).forEach((d, i) => {
                const info = wmoInfo(d.code, true);
                const card = new St.BoxLayout({
                    orientation: Clutter.Orientation.VERTICAL,
                    style_class: 'bi-weather-day-card',
                    x_expand: true,
                    x_align: Clutter.ActorAlign.FILL,
                });
                card.set_style(i === 0 ? activeCss : normalCss);
                card.add_child(new St.Label({
                    text: dayLabel(d.date, i),
                    style_class: 'bi-weather-day-name',
                    x_align: Clutter.ActorAlign.CENTER,
                }));
                const ic = new St.Icon({
                    icon_name: info.icon,
                    icon_size: 20,
                    style_class: 'bi-weather-day-icon',
                    x_align: Clutter.ActorAlign.CENTER,
                });
                if (i === 0) ic.set_style(`color: ${pal.accent};`);
                card.add_child(ic);
                card.add_child(new St.Label({
                    text: `${d.min}°/${d.max}°`,
                    style_class: 'bi-weather-day-temp',
                    x_align: Clutter.ActorAlign.CENTER,
                }));
                this._cardsRow.add_child(card);
            });
        } else {
            data.hourly.slice(0, 7).forEach((h, i) => {
                const info = wmoInfo(h.code, h.isDay);
                const card = new St.BoxLayout({
                    orientation: Clutter.Orientation.VERTICAL,
                    style_class: 'bi-weather-day-card',
                    x_expand: true,
                    x_align: Clutter.ActorAlign.FILL,
                });
                card.set_style(i === 0 ? activeCss : normalCss);
                card.add_child(new St.Label({
                    text: i === 0 ? 'Agora' : h.label,
                    style_class: 'bi-weather-day-name',
                    x_align: Clutter.ActorAlign.CENTER,
                }));
                const ic = new St.Icon({
                    icon_name: info.icon,
                    icon_size: 20,
                    style_class: 'bi-weather-day-icon',
                    x_align: Clutter.ActorAlign.CENTER,
                });
                if (i === 0) ic.set_style(`color: ${pal.accent};`);
                card.add_child(ic);
                card.add_child(new St.Label({
                    text: `${h.temp}° · ${h.rainProb}%`,
                    style_class: 'bi-weather-day-temp',
                    x_align: Clutter.ActorAlign.CENTER,
                }));
                this._cardsRow.add_child(card);
            });
        }
    }

    _drawSolarArc(area) {
        const cr = area.get_context();
        const [w, h] = area.get_surface_size();
        const pal = this._palette;
        const [ar, ag, ab] = hexToRgb(pal.accent);
        const [cr1, cg1, cb1] = hexToRgb(pal.card);
        const [dr, dg, db] = hexToRgb(pal.deep);
        const [fr, fg, fb] = hexToRgb(pal.fg);

        const now = new Date();
        const nowMin = now.getHours() * 60 + now.getMinutes();
        const cur = this._service.data?.current;
        const sunriseMin = minutesFromIso(cur?.sunrise, 6 * 60);
        const sunsetMin = minutesFromIso(cur?.sunset, 18 * 60);
        const horizonY = Math.round(h * 0.56);

        cr.save();
        roundedRect(cr, 0, 0, w, h, 14);
        cr.clip();

        // Sky band (above horizon) & night band (below horizon)
        const skyGrad = new Cairo.LinearGradient(0, 0, 0, horizonY);
        skyGrad.addColorStopRGBA(0, ar * 0.25 + cr1 * 0.75, ag * 0.25 + cg1 * 0.75, ab * 0.25 + cb1 * 0.75, 0.92);
        skyGrad.addColorStopRGBA(1, cr1, cg1, cb1, 0.85);
        cr.setSource(skyGrad);
        cr.rectangle(0, 0, w, horizonY);
        cr.fill();

        cr.setSourceRGBA(dr, dg, db, 0.92);
        cr.rectangle(0, horizonY, w, h - horizonY);
        cr.fill();

        // Horizon line
        cr.setSourceRGBA(fr, fg, fb, 0.22);
        cr.setLineWidth(1);
        cr.moveTo(12, horizonY);
        cr.lineTo(w - 12, horizonY);
        cr.stroke();

        // Phase label top-left
        cr.selectFontFace('Sans', Cairo.FontSlant.NORMAL, Cairo.FontWeight.BOLD);
        cr.setFontSize(10.5);
        cr.setSourceRGBA(fr, fg, fb, 0.72);
        cr.moveTo(12, 16);
        cr.showText(dayPhaseLabel(now.getHours()));

        // Cardinal markers along horizon (E · S · W)
        cr.setFontSize(9.5);
        cr.setSourceRGBA(fr, fg, fb, 0.48);
        for (const [label, frac] of [['L', 0.25], ['N/S', 0.50], ['O', 0.75]]) {
            const ext = cr.textExtents(label);
            cr.moveTo(w * frac - ext.width / 2, horizonY + 12);
            cr.showText(label);
        }

        // Sinusoidal solar curve across 24h (peaks at solar noon)
        const noonMin = (sunriseMin + sunsetMin) / 2;
        const padX = 16;
        const usableW = w - padX * 2;
        const amp = Math.min(horizonY - 14, h - horizonY - 12);
        const yForMinute = m => {
            const angle = ((m - noonMin) / (24 * 60)) * Math.PI * 2;
            return horizonY - Math.cos(angle) * amp;
        };

        // Full 24h subtle curve
        cr.setLineWidth(1.5);
        cr.setSourceRGBA(fr, fg, fb, 0.18);
        for (let i = 0; i <= 96; i++) {
            const frac = i / 96;
            const x = padX + usableW * frac;
            const y = yForMinute(frac * 1440);
            if (i === 0) cr.moveTo(x, y);
            else cr.lineTo(x, y);
        }
        cr.stroke();

        // Elapsed path highlighted in OKLCH accent
        const nowFrac = Math.min(1, Math.max(0, nowMin / 1440));
        const steps = Math.max(2, Math.round(nowFrac * 96));
        cr.setLineWidth(2.2);
        cr.setSourceRGBA(ar, ag, ab, 0.85);
        for (let i = 0; i <= steps; i++) {
            const frac = (i / steps) * nowFrac;
            const x = padX + usableW * frac;
            const y = yForMinute(frac * 1440);
            if (i === 0) cr.moveTo(x, y);
            else cr.lineTo(x, y);
        }
        cr.stroke();

        // Sun / Moon orb at exact current solar position
        const orbX = padX + usableW * nowFrac;
        const orbY = yForMinute(nowMin);
        const isDay = nowMin >= sunriseMin && nowMin <= sunsetMin;

        const halo = new Cairo.RadialGradient(orbX, orbY, 2, orbX, orbY, 15);
        halo.addColorStopRGBA(0, ar, ag, ab, 0.65);
        halo.addColorStopRGBA(1, ar, ag, ab, 0.0);
        cr.setSource(halo);
        cr.arc(orbX, orbY, 15, 0, Math.PI * 2);
        cr.fill();

        if (isDay) {
            // Glowing Sun with delicate rays
            cr.setSourceRGBA(ar, ag, ab, 1.0);
            cr.setLineWidth(1.3);
            for (let k = 0; k < 8; k++) {
                const a = (k * Math.PI) / 4;
                cr.moveTo(orbX + Math.cos(a) * 6.5, orbY + Math.sin(a) * 6.5);
                cr.lineTo(orbX + Math.cos(a) * 9.5, orbY + Math.sin(a) * 9.5);
            }
            cr.stroke();
            cr.arc(orbX, orbY, 4.8, 0, Math.PI * 2);
            cr.fill();
            cr.setSourceRGBA(1, 1, 1, 0.75);
            cr.arc(orbX, orbY, 2.2, 0, Math.PI * 2);
            cr.fill();
        } else {
            // Crescent Moon
            cr.setSourceRGBA(fr, fg, fb, 0.92);
            cr.arc(orbX, orbY, 5.5, 0, Math.PI * 2);
            cr.fill();
            cr.setSourceRGBA(dr, dg, db, 0.95);
            cr.arc(orbX + 2.6, orbY - 1.2, 4.6, 0, Math.PI * 2);
            cr.fill();
        }

        // Border rim
        roundedRect(cr, 0.5, 0.5, w - 1, h - 1, 14);
        cr.setSourceRGBA(fr, fg, fb, 0.09);
        cr.setLineWidth(1);
        cr.stroke();

        cr.restore();
        cr.$dispose();
    }

    destroy() {
        this._modeIndicator?.destroy();
        this._modeIndicator = null;
        if (this._clockTimerId) {
            GLib.Source.remove(this._clockTimerId);
            this._clockTimerId = 0;
        }
        this.actor.destroy();
    }
}
