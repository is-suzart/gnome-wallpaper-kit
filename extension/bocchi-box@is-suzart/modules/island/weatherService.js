import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Soup from 'gi://Soup?version=3.0';

Gio._promisify(Soup.Session.prototype, 'send_and_read_async', 'send_and_read_finish');

export function wmoInfo(code, isDay = true) {
    const c = Number(code);
    if (c === 0)
        return {label: isDay ? 'Céu limpo' : 'Noite limpa', icon: isDay ? 'weather-clear-symbolic' : 'weather-clear-night-symbolic'};
    if (c === 1)
        return {label: 'Predom. limpo', icon: isDay ? 'weather-few-clouds-symbolic' : 'weather-few-clouds-night-symbolic'};
    if (c === 2)
        return {label: 'Parcial. nublado', icon: isDay ? 'weather-few-clouds-symbolic' : 'weather-few-clouds-night-symbolic'};
    if (c === 3)
        return {label: 'Nublado', icon: 'weather-overcast-symbolic'};
    if (c === 45 || c === 48)
        return {label: 'Neblina', icon: 'weather-fog-symbolic'};
    if (c >= 51 && c <= 57)
        return {label: 'Garoa', icon: 'weather-showers-scattered-symbolic'};
    if ((c >= 61 && c <= 67) || (c >= 80 && c <= 82))
        return {label: c >= 65 || c === 82 ? 'Chuva forte' : 'Chuva', icon: 'weather-showers-symbolic'};
    if ((c >= 71 && c <= 77) || c === 85 || c === 86)
        return {label: 'Neve', icon: 'weather-snow-symbolic'};
    if (c >= 95)
        return {label: 'Tempestade', icon: 'weather-storm-symbolic'};
    return {label: 'Tempo variável', icon: isDay ? 'weather-few-clouds-symbolic' : 'weather-few-clouds-night-symbolic'};
}

export class WeatherService {
    constructor(settings, onUpdate) {
        this._settings = settings;
        this._onUpdate = onUpdate;
        this._soup = new Soup.Session({timeout: 12});
        this._soup.user_agent = 'BocchiIsland/1.0 (GNOME Shell)';
        this._cancel = null;
        this._timerId = 0;
        this._destroyed = false;
        this.loading = false;
        this.error = null;
        this.data = null;

        this._cacheDir = GLib.build_filenamev([GLib.get_user_cache_dir(), 'bocchi-island']);
        this._cachePath = GLib.build_filenamev([this._cacheDir, 'weather.json']);
        GLib.mkdir_with_parents(this._cacheDir, 0o700);
        this._loadCache();

        this._signals = [
            settings.connect('changed::weather-city', () => this.refresh(true)),
            settings.connect('changed::weather-unit', () => this.refresh(true)),
            settings.connect('changed::weather-refresh-minutes', () => this._reschedule()),
        ];

        this._reschedule();
        this._initIdleId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._initIdleId = 0;
            if (!this._destroyed)
                this.refresh(false).catch(() => {});
            return GLib.SOURCE_REMOVE;
        });
    }

    _loadCache() {
        try {
            if (!GLib.file_test(this._cachePath, GLib.FileTest.IS_REGULAR))
                return;
            const [ok, bytes] = GLib.file_get_contents(this._cachePath);
            if (!ok) return;
            const parsed = JSON.parse(new TextDecoder().decode(bytes));
            if (parsed?.current && parsed?.daily)
                this.data = parsed;
        } catch {
            // Ignore corrupt cache.
        }
    }

    _saveCache(data) {
        try {
            GLib.file_set_contents(this._cachePath, JSON.stringify(data));
        } catch {
            // Ignore cache write errors.
        }
    }

    _reschedule() {
        if (this._timerId) {
            GLib.Source.remove(this._timerId);
            this._timerId = 0;
        }
        const mins = Math.max(10, Math.min(180, this._settings.get_int('weather-refresh-minutes') || 30));
        this._timerId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, mins * 60, () => {
            if (this._destroyed) return GLib.SOURCE_REMOVE;
            this.refresh(false);
            return GLib.SOURCE_CONTINUE;
        });
    }

    async _fetchJson(url, cancellable) {
        const msg = Soup.Message.new('GET', url);
        if (!msg)
            throw new Error('URL inválida');
        const bytes = await this._soup.send_and_read_async(msg, GLib.PRIORITY_DEFAULT, cancellable);
        if (msg.status_code < 200 || msg.status_code >= 300)
            throw new Error(`HTTP ${msg.status_code}`);
        const text = new TextDecoder().decode(bytes.get_data());
        return JSON.parse(text);
    }

    async _resolveLocation(cancellable) {
        const customCity = (this._settings.get_string('weather-city') || '').trim();
        if (customCity) {
            const q = encodeURIComponent(customCity);
            const geo = await this._fetchJson(
                `https://geocoding-api.open-meteo.com/v1/search?name=${q}&count=1&language=pt&format=json`,
                cancellable
            );
            const hit = geo?.results?.[0];
            if (!hit)
                throw new Error(`Cidade não encontrada: ${customCity}`);
            return {
                lat: hit.latitude,
                lon: hit.longitude,
                city: hit.name,
                country: hit.country_code || '',
            };
        }

        // Auto-detect via IP (two lightweight zero-key providers)
        try {
            const ip = await this._fetchJson('https://ipwho.is/', cancellable);
            if (ip && ip.success !== false && Number.isFinite(ip.latitude) && Number.isFinite(ip.longitude)) {
                return {
                    lat: ip.latitude,
                    lon: ip.longitude,
                    city: ip.city || ip.region || 'Local atual',
                    country: ip.country_code || '',
                };
            }
        } catch {
            // Fall through to secondary provider.
        }

        const fb = await this._fetchJson('https://get.geojs.io/v1/ip/geo.json', cancellable);
        const lat = Number.parseFloat(fb?.latitude);
        const lon = Number.parseFloat(fb?.longitude);
        if (!Number.isFinite(lat) || !Number.isFinite(lon))
            throw new Error('Não foi possível detectar sua localização');
        return {
            lat,
            lon,
            city: fb.city || fb.region || 'Local atual',
            country: fb.country_code || '',
        };
    }

    async refresh(force = false) {
        if (this._destroyed) return;
        const unit = this._settings.get_string('weather-unit') === 'fahrenheit' ? 'fahrenheit' : 'celsius';
        const customCity = (this._settings.get_string('weather-city') || '').trim();
        if (!force && this.data && this.data.unit === unit && (this.data.queryCity ?? '') === customCity) {
            const ageMs = Date.now() - (this.data.fetchedAt || 0);
            if (ageMs < 10 * 60 * 1000) {
                this._onUpdate?.(this.data);
                return;
            }
        }

        this._cancel?.cancel();
        const cancel = new Gio.Cancellable();
        this._cancel = cancel;
        this.loading = true;
        this.error = null;
        this._onUpdate?.(this.data);

        try {
            const loc = await this._resolveLocation(cancel);
            if (this._destroyed || cancel.is_cancelled()) return;
            const url =
                `https://api.open-meteo.com/v1/forecast?latitude=${loc.lat}&longitude=${loc.lon}` +
                '&current=temperature_2m,apparent_temperature,relative_humidity_2m,precipitation,weather_code,surface_pressure,wind_speed_10m,is_day' +
                '&hourly=temperature_2m,weather_code,precipitation_probability,is_day' +
                '&daily=weather_code,temperature_2m_max,temperature_2m_min,sunrise,sunset,precipitation_probability_max' +
                `&forecast_days=7&timezone=auto&temperature_unit=${unit}`;

            const raw = await this._fetchJson(url, cancel);
            if (this._destroyed || cancel.is_cancelled()) return;

            const cur = raw.current || {};
            const daily = raw.daily || {};
            const hourly = raw.hourly || {};

            const days = (daily.time || []).slice(0, 7).map((dateStr, i) => ({
                date: dateStr,
                code: daily.weather_code?.[i] ?? 0,
                max: Math.round(daily.temperature_2m_max?.[i] ?? 0),
                min: Math.round(daily.temperature_2m_min?.[i] ?? 0),
                sunrise: daily.sunrise?.[i] ?? '',
                sunset: daily.sunset?.[i] ?? '',
                rainProb: Math.round(daily.precipitation_probability_max?.[i] ?? 0),
            }));

            // Pick next 12 upcoming hours starting from current local hour
            const nowIsoPrefix = (cur.time || '').slice(0, 13);
            const times = hourly.time || [];
            let startIdx = times.findIndex(t => t.slice(0, 13) >= nowIsoPrefix);
            if (startIdx < 0) startIdx = 0;
            const hours = times.slice(startIdx, startIdx + 12).map((timeStr, offset) => {
                const idx = startIdx + offset;
                return {
                    time: timeStr,
                    label: timeStr.slice(11, 16),
                    temp: Math.round(hourly.temperature_2m?.[idx] ?? 0),
                    code: hourly.weather_code?.[idx] ?? 0,
                    rainProb: Math.round(hourly.precipitation_probability?.[idx] ?? 0),
                    isDay: Boolean(hourly.is_day?.[idx] ?? 1),
                };
            });

            this.data = {
                fetchedAt: Date.now(),
                unit,
                unitSymbol: unit === 'fahrenheit' ? '°F' : '°C',
                queryCity: customCity,
                city: loc.city,
                country: loc.country,
                current: {
                    temp: Math.round(cur.temperature_2m ?? 0),
                    feelsLike: Math.round(cur.apparent_temperature ?? 0),
                    humidity: Math.round(cur.relative_humidity_2m ?? 0),
                    precip: Number(cur.precipitation ?? 0),
                    rainProb: days[0]?.rainProb ?? 0,
                    wind: Math.round(cur.wind_speed_10m ?? 0),
                    pressure: Math.round(cur.surface_pressure ?? 0),
                    code: cur.weather_code ?? 0,
                    isDay: Boolean(cur.is_day ?? 1),
                    sunrise: days[0]?.sunrise ?? '',
                    sunset: days[0]?.sunset ?? '',
                },
                daily: days,
                hourly: hours,
            };
            this._saveCache(this.data);
            this.error = null;
        } catch (error) {
            if (!cancel.is_cancelled() && !this._destroyed)
                this.error = error.message || 'Falha ao obter previsão';
        } finally {
            if (this._cancel === cancel)
                this._cancel = null;
            this.loading = false;
            if (!this._destroyed)
                this._onUpdate?.(this.data);
        }
    }

    destroy() {
        this._destroyed = true;
        if (this._initIdleId) {
            GLib.Source.remove(this._initIdleId);
            this._initIdleId = 0;
        }
        this._cancel?.cancel();
        this._cancel = null;
        if (this._timerId) {
            GLib.Source.remove(this._timerId);
            this._timerId = 0;
        }
        for (const id of this._signals)
            this._settings.disconnect(id);
        this._signals = [];
        this._soup?.abort();
        this._soup = null;
    }
}
