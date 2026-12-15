import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

const MPRIS_PREFIX = 'org.mpris.MediaPlayer2.';
const MPRIS_PATH = '/org/mpris/MediaPlayer2';
const MPRIS_IFACE = 'org.mpris.MediaPlayer2';
const PLAYER_IFACE = 'org.mpris.MediaPlayer2.Player';
const PROPS_IFACE = 'org.freedesktop.DBus.Properties';
const DBUS_NAME = 'org.freedesktop.DBus';
const DBUS_PATH = '/org/freedesktop/DBus';

function unwrap(v) {
    return v instanceof GLib.Variant ? v.deepUnpack() : v;
}

class MprisPlayer {
    constructor(busName, onUpdate) {
        this.busName = busName;
        this._onUpdate = onUpdate;
        this._destroyed = false;
        this._signals = [];
        this.identity = busName.slice(MPRIS_PREFIX.length).split('.')[0];
        this.desktopEntry = '';
        this.status = 'Stopped';
        this.title = '';
        this.artist = '';
        this.album = '';
        this.artUrl = '';
        this.trackId = '';
        this.lengthUs = 0;
        this.positionUs = 0;
        this.positionAnchorMs = GLib.get_monotonic_time() / 1000;
        this.rate = 1.0;
        this.shuffle = false;
        this.loopStatus = 'None';
        this.canPlay = true;
        this.canPause = true;
        this.canGoNext = true;
        this.canGoPrevious = true;
        this.canSeek = true;
        this._subscribe();
        this.refresh();
    }

    _subscribe() {
        const bus = Gio.DBus.session;
        this._signals.push(
            bus.signal_subscribe(
                this.busName, PROPS_IFACE, 'PropertiesChanged', MPRIS_PATH, null,
                Gio.DBusSignalFlags.NONE,
                (_conn, _sender, _path, _iface, _sig, params) => {
                    if (this._destroyed) return;
                    const [ifaceName, changed] = params.deepUnpack();
                    if (ifaceName === PLAYER_IFACE)
                        this._applyPlayerProps(changed);
                    else if (ifaceName === MPRIS_IFACE)
                        this._applyRootProps(changed);
                }
            ),
            bus.signal_subscribe(
                this.busName, PLAYER_IFACE, 'Seeked', MPRIS_PATH, null,
                Gio.DBusSignalFlags.NONE,
                (_conn, _sender, _path, _iface, _sig, params) => {
                    if (this._destroyed) return;
                    const [pos] = params.deepUnpack();
                    this.positionUs = Number(pos) || 0;
                    this.positionAnchorMs = GLib.get_monotonic_time() / 1000;
                    this._onUpdate?.(this);
                }
            ),
        );
    }

    refresh() {
        const bus = Gio.DBus.session;
        bus.call(
            this.busName, MPRIS_PATH, PROPS_IFACE, 'GetAll',
            new GLib.Variant('(s)', [MPRIS_IFACE]),
            null, Gio.DBusCallFlags.NONE, 1500, null,
            (conn, res) => {
                if (this._destroyed) return;
                try {
                    const [props] = conn.call_finish(res).deepUnpack();
                    this._applyRootProps(props);
                } catch {
                    // Ignore transient players.
                }
            }
        );
        bus.call(
            this.busName, MPRIS_PATH, PROPS_IFACE, 'GetAll',
            new GLib.Variant('(s)', [PLAYER_IFACE]),
            null, Gio.DBusCallFlags.NONE, 1500, null,
            (conn, res) => {
                if (this._destroyed) return;
                try {
                    const [props] = conn.call_finish(res).deepUnpack();
                    this._applyPlayerProps(props);
                } catch {
                    // Ignore transient players.
                }
            }
        );
    }

    fetchPosition() {
        if (this._destroyed) return;
        Gio.DBus.session.call(
            this.busName, MPRIS_PATH, PROPS_IFACE, 'Get',
            new GLib.Variant('(ss)', [PLAYER_IFACE, 'Position']),
            null, Gio.DBusCallFlags.NONE, 1000, null,
            (conn, res) => {
                if (this._destroyed) return;
                try {
                    const [val] = conn.call_finish(res).deepUnpack();
                    this.positionUs = Number(unwrap(val)) || 0;
                    this.positionAnchorMs = GLib.get_monotonic_time() / 1000;
                    this._onUpdate?.(this);
                } catch {
                    // Some players do not expose Position.
                }
            }
        );
    }

    _applyRootProps(props) {
        if ('Identity' in props)
            this.identity = String(unwrap(props.Identity) || this.identity);
        if ('DesktopEntry' in props)
            this.desktopEntry = String(unwrap(props.DesktopEntry) || '');
        this._onUpdate?.(this);
    }

    _applyPlayerProps(props) {
        let shouldQueryPos = false;
        if ('PlaybackStatus' in props) {
            const prev = this.status;
            this.status = String(unwrap(props.PlaybackStatus) || 'Stopped');
            if (prev !== this.status)
                shouldQueryPos = true;
        }
        if ('Rate' in props)
            this.rate = Number(unwrap(props.Rate)) || 1.0;
        if ('Shuffle' in props)
            this.shuffle = Boolean(unwrap(props.Shuffle));
        if ('LoopStatus' in props)
            this.loopStatus = String(unwrap(props.LoopStatus) || 'None');
        if ('CanPlay' in props) this.canPlay = Boolean(unwrap(props.CanPlay));
        if ('CanPause' in props) this.canPause = Boolean(unwrap(props.CanPause));
        if ('CanGoNext' in props) this.canGoNext = Boolean(unwrap(props.CanGoNext));
        if ('CanGoPrevious' in props) this.canGoPrevious = Boolean(unwrap(props.CanGoPrevious));
        if ('CanSeek' in props) this.canSeek = Boolean(unwrap(props.CanSeek));
        if ('Position' in props) {
            this.positionUs = Number(unwrap(props.Position)) || 0;
            this.positionAnchorMs = GLib.get_monotonic_time() / 1000;
        }
        if ('Metadata' in props) {
            const meta = unwrap(props.Metadata) || {};
            const rawTitle = unwrap(meta['xesam:title']);
            const rawArtist = unwrap(meta['xesam:artist']);
            const rawAlbum = unwrap(meta['xesam:album']);
            const rawArt = unwrap(meta['mpris:artUrl']);
            const rawLen = unwrap(meta['mpris:length']);
            const rawTrack = unwrap(meta['mpris:trackid']);

            const nextTrack = String(rawTrack || rawTitle || '');
            if (nextTrack !== this.trackId) {
                this.trackId = nextTrack;
                this.positionUs = 0;
                this.positionAnchorMs = GLib.get_monotonic_time() / 1000;
                shouldQueryPos = true;
            }
            this.title = typeof rawTitle === 'string' ? rawTitle : '';
            this.artist = Array.isArray(rawArtist) ? rawArtist.filter(Boolean).join(', ')
                : (typeof rawArtist === 'string' ? rawArtist : '');
            this.album = typeof rawAlbum === 'string' ? rawAlbum : '';
            this.artUrl = typeof rawArt === 'string' ? rawArt : '';
            this.lengthUs = Number(rawLen) || 0;
        }
        this._onUpdate?.(this);
        if (shouldQueryPos)
            this.fetchPosition();
    }

    currentPositionUs() {
        if (this.status !== 'Playing')
            return Math.max(0, Math.min(this.lengthUs || Infinity, this.positionUs));
        const nowMs = GLib.get_monotonic_time() / 1000;
        const elapsedUs = Math.max(0, (nowMs - this.positionAnchorMs) * 1000 * this.rate);
        const pos = this.positionUs + elapsedUs;
        return this.lengthUs > 0 ? Math.min(this.lengthUs, pos) : pos;
    }

    _call(method, args = null) {
        Gio.DBus.session.call(
            this.busName, MPRIS_PATH, PLAYER_IFACE, method,
            args, null, Gio.DBusCallFlags.NONE, 1500, null,
            (conn, res) => {
                try {
                    conn.call_finish(res);
                } catch {
                    // Ignore unsupported player action.
                }
            }
        );
    }

    _setProp(name, variant) {
        Gio.DBus.session.call(
            this.busName, MPRIS_PATH, PROPS_IFACE, 'Set',
            new GLib.Variant('(ssv)', [PLAYER_IFACE, name, variant]),
            null, Gio.DBusCallFlags.NONE, 1500, null,
            (conn, res) => {
                try {
                    conn.call_finish(res);
                } catch {
                    // Some players do not support Shuffle/LoopStatus writes.
                }
            }
        );
    }

    playPause() { this._call('PlayPause'); }
    next() { this._call('Next'); }
    previous() { this._call('Previous'); }

    toggleShuffle() {
        const next = !this.shuffle;
        this.shuffle = next;
        this._setProp('Shuffle', new GLib.Variant('b', next));
        this._onUpdate?.(this);
    }

    cycleLoop() {
        const order = ['None', 'Playlist', 'Track'];
        const next = order[(order.indexOf(this.loopStatus) + 1) % order.length];
        this.loopStatus = next;
        this._setProp('LoopStatus', new GLib.Variant('s', next));
        this._onUpdate?.(this);
    }

    seekTo(targetUs) {
        if (!this.canSeek || this.lengthUs <= 0)
            return;
        const clamped = Math.max(0, Math.min(this.lengthUs, Math.round(targetUs)));
        if (this.trackId && this.trackId.startsWith('/')) {
            this._call('SetPosition', new GLib.Variant('(ox)', [this.trackId, clamped]));
        } else {
            const delta = clamped - Math.round(this.currentPositionUs());
            this._call('Seek', new GLib.Variant('(x)', [delta]));
        }
        this.positionUs = clamped;
        this.positionAnchorMs = GLib.get_monotonic_time() / 1000;
        this._onUpdate?.(this);
    }

    destroy() {
        this._destroyed = true;
        const bus = Gio.DBus.session;
        for (const id of this._signals)
            bus.signal_unsubscribe(id);
        this._signals = [];
    }
}

export class MprisManager {
    constructor(onChange) {
        this._onChange = onChange;
        this._players = new Map();
        this._selectedName = null;
        this._destroyed = false;

        this._ownerSubId = Gio.DBus.session.signal_subscribe(
            DBUS_NAME, DBUS_NAME, 'NameOwnerChanged', DBUS_PATH, null,
            Gio.DBusSignalFlags.NONE,
            (_conn, _sender, _path, _iface, _sig, params) => {
                if (this._destroyed) return;
                const [name, oldOwner, newOwner] = params.deepUnpack();
                if (!name.startsWith(MPRIS_PREFIX)) return;
                if (newOwner && !this._players.has(name))
                    this._addPlayer(name);
                else if (!newOwner && oldOwner && this._players.has(name))
                    this._removePlayer(name);
            }
        );

        Gio.DBus.session.call(
            DBUS_NAME, DBUS_PATH, DBUS_NAME, 'ListNames',
            null, null, Gio.DBusCallFlags.NONE, 2000, null,
            (conn, res) => {
                if (this._destroyed) return;
                try {
                    const [names] = conn.call_finish(res).deepUnpack();
                    for (const name of names) {
                        if (name.startsWith(MPRIS_PREFIX) && !this._players.has(name))
                            this._addPlayer(name);
                    }
                } catch {
                    // Ignore.
                }
            }
        );
    }

    _addPlayer(busName) {
        const player = new MprisPlayer(busName, () => this._onChange?.());
        this._players.set(busName, player);
        this._onChange?.();
    }

    _removePlayer(busName) {
        const player = this._players.get(busName);
        if (!player) return;
        player.destroy();
        this._players.delete(busName);
        if (this._selectedName === busName)
            this._selectedName = null;
        this._onChange?.();
    }

    get players() {
        return [...this._players.values()].filter(p => p.title || p.status !== 'Stopped');
    }

    selectPlayer(busName) {
        this._selectedName = busName;
        this._onChange?.();
    }

    get activePlayer() {
        const list = this.players;
        if (!list.length)
            return null;
        if (this._selectedName && this._players.has(this._selectedName)) {
            const selected = this._players.get(this._selectedName);
            if (selected.title || selected.status !== 'Stopped')
                return selected;
        }
        const playing = list.find(p => p.status === 'Playing');
        return playing ?? list[0];
    }

    isPlaying() {
        return this.players.some(p => p.status === 'Playing');
    }

    destroy() {
        this._destroyed = true;
        if (this._ownerSubId) {
            Gio.DBus.session.signal_unsubscribe(this._ownerSubId);
            this._ownerSubId = 0;
        }
        for (const player of this._players.values())
            player.destroy();
        this._players.clear();
    }
}
