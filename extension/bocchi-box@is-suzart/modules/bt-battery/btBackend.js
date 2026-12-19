import Gio from 'gi://Gio';
import GioUnix from 'gi://GioUnix';
import GLib from 'gi://GLib';

const FAST_PAIR_UUID = 'df21fe2c-2515-4fdb-8886-f12c4d67927c';
const PROFILE_PATH = '/com/bocchi/BtBatteryFastPair';

const PROFILE_XML = `
<node>
  <interface name="org.bluez.Profile1">
    <method name="Release"/>
    <method name="NewConnection">
      <arg name="device" type="o" direction="in"/>
      <arg name="fd" type="h" direction="in"/>
      <arg name="fd_properties" type="a{sv}" direction="in"/>
    </method>
    <method name="RequestDisconnection">
      <arg name="device" type="o" direction="in"/>
    </method>
  </interface>
</node>
`;

function decodeBatteryByte(byte) {
    const val = byte & 0x7F;
    if (val === 0x7F || val > 100)
        return {pct: null, charging: false};
    return {pct: val, charging: Boolean(byte & 0x80)};
}

function symbolicIconForDevice(iconName, name) {
    const lower = `${iconName || ''} ${name || ''}`.toLowerCase();
    if (lower.includes('headphone') || lower.includes('buds') || lower.includes('airpod') || lower.includes('earbud'))
        return 'audio-headphones-symbolic';
    if (lower.includes('headset'))
        return 'audio-headset-symbolic';
    if (lower.includes('mouse'))
        return 'input-mouse-symbolic';
    if (lower.includes('keyboard'))
        return 'input-keyboard-symbolic';
    if (lower.includes('gaming') || lower.includes('controller') || lower.includes('gamepad') || lower.includes('dualsense') || lower.includes('xbox'))
        return 'input-gaming-symbolic';
    if (lower.includes('speaker') || lower.includes('audio'))
        return 'audio-speakers-symbolic';
    return 'bluetooth-active-symbolic';
}

export function summaryPercent(dev) {
    if (!dev)
        return null;
    const buds = [dev.left, dev.right].filter(v => typeof v === 'number');
    if (buds.length > 0)
        return Math.min(...buds);
    return typeof dev.singlePct === 'number' ? dev.singlePct : null;
}

export class BluetoothBatteryBackend {
    constructor(onChanged) {
        this._onChanged = onChanged;
        this._bus = Gio.DBus.system;
        this._destroyed = false;
        this._devices = new Map(); // path -> device record
        this._streams = new Map(); // path -> {stream, cancellable, buf}
        this._connectTimers = new Map(); // path -> sourceId
        this._subIds = [];
        this._regId = 0;
        this._profileRegistered = false;

        this._registerFastPairProfile();
        this._subscribeBluez();
        this._loadInitialDevices();
    }

    getConnectedWithBattery() {
        const list = [];
        for (const dev of this._devices.values()) {
            if (!dev.connected)
                continue;
            const hasBattery = typeof dev.singlePct === 'number' ||
                typeof dev.left === 'number' ||
                typeof dev.right === 'number' ||
                typeof dev.casePct === 'number';
            if (hasBattery)
                list.push(dev);
        }
        list.sort((a, b) => a.name.localeCompare(b.name));
        return list;
    }

    _registerFastPairProfile() {
        try {
            const ifaceInfo = Gio.DBusNodeInfo.new_for_xml(PROFILE_XML).interfaces[0];
            this._regId = this._bus.register_object(
                PROFILE_PATH,
                ifaceInfo,
                (conn, sender, path, iface, method, params, inv) =>
                    this._onProfileCall(method, params, inv),
                null,
                null
            );

            this._bus.call(
                'org.bluez',
                '/org/bluez',
                'org.bluez.ProfileManager1',
                'RegisterProfile',
                new GLib.Variant('(osa{sv})', [
                    PROFILE_PATH,
                    FAST_PAIR_UUID,
                    {
                        Role: new GLib.Variant('s', 'client'),
                        AutoConnect: new GLib.Variant('b', false),
                    },
                ]),
                null,
                Gio.DBusCallFlags.NONE,
                4000,
                null,
                (conn, res) => {
                    try {
                        conn.call_finish(res);
                        this._profileRegistered = true;
                        for (const dev of this._devices.values()) {
                            if (dev.connected && dev.hasFastPair)
                                this._scheduleFastPairConnect(dev.path, 350);
                        }
                    } catch (error) {
                        console.warn(`Bocchi BT Battery (RegisterProfile): ${error.message}`);
                    }
                }
            );
        } catch (error) {
            console.warn(`Bocchi BT Battery (profile init): ${error.message}`);
        }
    }

    _onProfileCall(method, params, inv) {
        if (method === 'NewConnection') {
            try {
                const [devVariant, fdIdxVariant] = params.unpack();
                const devPath = devVariant.deepUnpack();
                const fdIdx = fdIdxVariant.deepUnpack();
                const fdList = inv.get_message().get_unix_fd_list();
                const fd = fdList.get(fdIdx);
                inv.return_value(null);
                if (!this._destroyed && fd >= 0)
                    this._attachStream(devPath, fd);
            } catch (error) {
                inv.return_dbus_error('org.bluez.Error.Failed', error.message);
            }
            return;
        }
        if (method === 'RequestDisconnection') {
            try {
                const [devVariant] = params.unpack();
                this._closeStream(devVariant.deepUnpack());
            } catch {
                // Ignore malformed path.
            }
            inv.return_value(null);
            return;
        }
        // Release
        this._closeAllStreams();
        inv.return_value(null);
    }

    _attachStream(devPath, fd) {
        this._closeStream(devPath);
        const stream = new GioUnix.InputStream({fd, close_fd: true});
        const entry = {
            stream,
            cancellable: new Gio.Cancellable(),
            buf: [],
        };
        this._streams.set(devPath, entry);
        this._readLoop(devPath, entry);
    }

    _readLoop(devPath, entry) {
        if (this._destroyed || entry.cancellable.is_cancelled() || this._streams.get(devPath) !== entry)
            return;
        entry.stream.read_bytes_async(
            256,
            GLib.PRIORITY_DEFAULT_IDLE,
            entry.cancellable,
            (s, res) => {
                if (this._destroyed || entry.cancellable.is_cancelled() || this._streams.get(devPath) !== entry)
                    return;
                try {
                    const gbytes = s.read_bytes_finish(res);
                    if (!gbytes || gbytes.get_size() === 0) {
                        this._closeStream(devPath);
                        return;
                    }
                    const chunk = gbytes.get_data();
                    for (let i = 0; i < chunk.length; i++)
                        entry.buf.push(chunk[i]);
                    this._parseFastPairBuffer(devPath, entry);
                    this._readLoop(devPath, entry);
                } catch {
                    this._closeStream(devPath);
                }
            }
        );
    }

    _parseFastPairBuffer(devPath, entry) {
        const buf = entry.buf;
        let offset = 0;
        let updated = false;

        while (offset + 4 <= buf.length) {
            const grp = buf[offset];
            const code = buf[offset + 1];
            const plen = (buf[offset + 2] << 8) | buf[offset + 3];
            if (plen > 512) {
                // Resync if stream ever drifted
                offset += 1;
                continue;
            }
            if (offset + 4 + plen > buf.length)
                break;

            if (grp === 0x03 && code === 0x03 && plen >= 3) {
                const left = decodeBatteryByte(buf[offset + 4]);
                const right = decodeBatteryByte(buf[offset + 5]);
                const caseInfo = decodeBatteryByte(buf[offset + 6]);
                const dev = this._devices.get(devPath);
                if (dev) {
                    dev.left = left.pct;
                    dev.leftChg = left.charging;
                    dev.right = right.pct;
                    dev.rightChg = right.charging;
                    dev.casePct = caseInfo.pct;
                    dev.caseChg = caseInfo.charging;
                    updated = true;
                }
            }
            offset += 4 + plen;
        }

        if (offset > 0)
            entry.buf = buf.slice(offset);
        if (updated)
            this._onChanged?.();
    }

    _scheduleFastPairConnect(devPath, delayMs = 800) {
        if (this._destroyed || !this._profileRegistered || this._streams.has(devPath))
            return;
        const old = this._connectTimers.get(devPath);
        if (old)
            GLib.Source.remove(old);
        const id = GLib.timeout_add(GLib.PRIORITY_DEFAULT, delayMs, () => {
            this._connectTimers.delete(devPath);
            if (this._destroyed || this._streams.has(devPath))
                return GLib.SOURCE_REMOVE;
            const dev = this._devices.get(devPath);
            if (!dev?.connected || !dev.hasFastPair)
                return GLib.SOURCE_REMOVE;
            this._bus.call(
                'org.bluez',
                devPath,
                'org.bluez.Device1',
                'ConnectProfile',
                new GLib.Variant('(s)', [FAST_PAIR_UUID]),
                null,
                Gio.DBusCallFlags.NONE,
                5000,
                null,
                (conn, res) => {
                    try {
                        conn.call_finish(res);
                    } catch {
                        // Earbuds may refuse RFCOMM transiently while waking; Battery1 remains active.
                    }
                }
            );
            return GLib.SOURCE_REMOVE;
        });
        this._connectTimers.set(devPath, id);
    }

    _closeStream(devPath) {
        const timer = this._connectTimers.get(devPath);
        if (timer) {
            GLib.Source.remove(timer);
            this._connectTimers.delete(devPath);
        }
        const entry = this._streams.get(devPath);
        if (!entry)
            return;
        this._streams.delete(devPath);
        entry.cancellable.cancel();
        try {
            entry.stream.close(null);
        } catch {
            // Ignore close errors.
        }
    }

    _closeAllStreams() {
        for (const path of [...this._streams.keys()])
            this._closeStream(path);
        for (const id of this._connectTimers.values())
            GLib.Source.remove(id);
        this._connectTimers.clear();
    }

    _subscribeBluez() {
        this._subIds.push(
            this._bus.signal_subscribe(
                'org.bluez',
                'org.freedesktop.DBus.ObjectManager',
                'InterfacesAdded',
                '/',
                null,
                Gio.DBusSignalFlags.NONE,
                (_c, _s, _p, _i, _sig, params) => {
                    const [path, ifaces] = params.recursiveUnpack();
                    this._ingestObject(path, ifaces);
                }
            ),
            this._bus.signal_subscribe(
                'org.bluez',
                'org.freedesktop.DBus.ObjectManager',
                'InterfacesRemoved',
                '/',
                null,
                Gio.DBusSignalFlags.NONE,
                (_c, _s, _p, _i, _sig, params) => {
                    const [path, ifaces] = params.recursiveUnpack();
                    if (ifaces.includes('org.bluez.Device1')) {
                        this._closeStream(path);
                        if (this._devices.delete(path))
                            this._onChanged?.();
                    } else if (ifaces.includes('org.bluez.Battery1')) {
                        const dev = this._devices.get(path);
                        if (dev) {
                            dev.singlePct = null;
                            this._onChanged?.();
                        }
                    }
                }
            ),
            this._bus.signal_subscribe(
                'org.bluez',
                'org.freedesktop.DBus.Properties',
                'PropertiesChanged',
                null,
                null,
                Gio.DBusSignalFlags.NONE,
                (_c, _s, path, _i, _sig, params) => {
                    const [ifaceName, changed] = params.recursiveUnpack();
                    if (ifaceName === 'org.bluez.Device1')
                        this._updateDeviceProps(path, changed);
                    else if (ifaceName === 'org.bluez.Battery1')
                        this._updateBatteryProps(path, changed);
                }
            )
        );
    }

    _loadInitialDevices() {
        this._bus.call(
            'org.bluez',
            '/',
            'org.freedesktop.DBus.ObjectManager',
            'GetManagedObjects',
            null,
            null,
            Gio.DBusCallFlags.NONE,
            4000,
            null,
            (conn, res) => {
                if (this._destroyed)
                    return;
                try {
                    const [objects] = conn.call_finish(res).recursiveUnpack();
                    for (const [path, ifaces] of Object.entries(objects))
                        this._ingestObject(path, ifaces);
                } catch (error) {
                    console.warn(`Bocchi BT Battery (GetManagedObjects): ${error.message}`);
                }
            }
        );
    }

    _ingestObject(path, ifaces) {
        if (!ifaces || typeof ifaces !== 'object')
            return;
        if (ifaces['org.bluez.Device1'])
            this._updateDeviceProps(path, ifaces['org.bluez.Device1']);
        if (ifaces['org.bluez.Battery1'])
            this._updateBatteryProps(path, ifaces['org.bluez.Battery1']);
    }

    _ensureDevice(path) {
        let dev = this._devices.get(path);
        if (!dev) {
            dev = {
                path,
                name: 'Bluetooth',
                iconName: 'bluetooth-active-symbolic',
                connected: false,
                hasFastPair: false,
                singlePct: null,
                left: null,
                right: null,
                casePct: null,
                leftChg: false,
                rightChg: false,
                caseChg: false,
            };
            this._devices.set(path, dev);
        }
        return dev;
    }

    _updateDeviceProps(path, props) {
        const dev = this._ensureDevice(path);
        const wasConnected = dev.connected;
        if (typeof props.Alias === 'string' && props.Alias)
            dev.name = props.Alias;
        else if (typeof props.Name === 'string' && props.Name)
            dev.name = props.Name;
        if (typeof props.Icon === 'string')
            dev.iconName = symbolicIconForDevice(props.Icon, dev.name);
        else
            dev.iconName = symbolicIconForDevice(dev.iconName, dev.name);
        if (Array.isArray(props.UUIDs))
            dev.hasFastPair = props.UUIDs.some(u => String(u).toLowerCase() === FAST_PAIR_UUID);
        if (typeof props.Connected === 'boolean')
            dev.connected = props.Connected;

        if (dev.connected && dev.hasFastPair) {
            this._scheduleFastPairConnect(path, wasConnected ? 400 : 1200);
        } else if (!dev.connected) {
            this._closeStream(path);
            dev.left = dev.right = dev.casePct = null;
            dev.leftChg = dev.rightChg = dev.caseChg = false;
        }
        this._onChanged?.();
    }

    _updateBatteryProps(path, props) {
        const dev = this._ensureDevice(path);
        if (typeof props.Percentage === 'number') {
            dev.singlePct = props.Percentage;
            this._onChanged?.();
        }
    }

    destroy() {
        this._destroyed = true;
        this._closeAllStreams();
        for (const id of this._subIds)
            this._bus.signal_unsubscribe(id);
        this._subIds = [];

        if (this._profileRegistered) {
            try {
                this._bus.call_sync(
                    'org.bluez',
                    '/org/bluez',
                    'org.bluez.ProfileManager1',
                    'UnregisterProfile',
                    new GLib.Variant('(o)', [PROFILE_PATH]),
                    null,
                    Gio.DBusCallFlags.NONE,
                    -1,
                    null
                );
            } catch {
                // Ignore if BlueZ restarted.
            }
            this._profileRegistered = false;
        }
        if (this._regId) {
            this._bus.unregister_object(this._regId);
            this._regId = 0;
        }
        this._devices.clear();
    }
}
