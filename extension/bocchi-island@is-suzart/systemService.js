import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

const HISTORY_LEN = 42;
const POLL_MS = 1500;
const DISK_POLL_EVERY = 10; // refresh disks every ~15s while open
const PAGE_BYTES = 4096;

const PROC_AWK = `
{
  i = index($0, "(");
  j = 0;
  for (k = length($0); k >= 1; k--) {
    if (substr($0, k, 1) == ")") { j = k; break; }
  }
  if (i > 0 && j > i) {
    comm = substr($0, i + 1, j - i - 1);
    rest = substr($0, j + 2);
    split(rest, f, " ");
    total++;
    if (f[22] + 0 > 0) {
      print FILENAME "\\t" comm "\\t" (f[12] + f[13]) "\\t" f[22];
    }
  }
}
END { print "__TOTAL__\\t" total; }
`;

const APP_ALIASES = new Map([
    ['vivaldi-bin', {name: 'Vivaldi', desktop: 'vivaldi-stable.desktop', icon: 'vivaldi'}],
    ['chrome', {name: 'Google Chrome', desktop: 'google-chrome.desktop', icon: 'google-chrome'}],
    ['chromium', {name: 'Chromium', desktop: 'chromium.desktop', icon: 'chromium'}],
    ['brave', {name: 'Brave', desktop: 'brave-browser.desktop', icon: 'brave-browser'}],
    ['firefox', {name: 'Firefox', desktop: 'firefox.desktop', icon: 'firefox'}],
    ['firefox-bin', {name: 'Firefox', desktop: 'firefox.desktop', icon: 'firefox'}],
    ['zen-bin', {name: 'Zen Browser', desktop: 'zen.desktop', icon: 'web-browser-symbolic'}],
    ['discord', {name: 'Discord', desktop: 'com.discordapp.Discord.desktop', icon: 'discord'}],
    ['vesktop', {name: 'Vesktop', desktop: 'vesktop.desktop', icon: 'discord'}],
    ['steam', {name: 'Steam', desktop: 'steam.desktop', icon: 'steam'}],
    ['steamwebhelper', {name: 'Steam', desktop: 'steam.desktop', icon: 'steam'}],
    ['antigravity', {name: 'Antigravity', desktop: 'antigravity.desktop', icon: 'applications-development-symbolic'}],
    ['code', {name: 'VS Code', desktop: 'code.desktop', icon: 'code'}],
    ['gnome-shell', {name: 'GNOME Shell', desktop: null, icon: 'preferences-desktop-symbolic'}],
    ['nautilus', {name: 'Arquivos', desktop: 'org.gnome.Nautilus.desktop', icon: 'org.gnome.Nautilus'}],
    ['ptyxis', {name: 'Ptyxis', desktop: 'org.gnome.Ptyxis.desktop', icon: 'utilities-terminal-symbolic'}],
    ['alacritty', {name: 'Alacritty', desktop: 'Alacritty.desktop', icon: 'utilities-terminal-symbolic'}],
    ['ghostty', {name: 'Ghostty', desktop: 'com.mitchellh.ghostty.desktop', icon: 'utilities-terminal-symbolic'}],
    ['spotify', {name: 'Spotify', desktop: 'spotify.desktop', icon: 'spotify'}],
    ['ytm-rs', {name: 'YouTube Music', desktop: null, icon: 'audio-x-generic-symbolic'}],
    ['obs', {name: 'OBS Studio', desktop: 'com.obsproject.Studio.desktop', icon: 'camera-video-symbolic'}],
    ['blender', {name: 'Blender', desktop: 'blender.desktop', icon: 'applications-graphics-symbolic'}],
    ['linux-wallpaper', {name: 'Wallpaper Engine', desktop: null, icon: 'preferences-desktop-wallpaper-symbolic'}],
    ['python3', {name: 'Python', desktop: null, icon: 'text-x-script-symbolic'}],
    ['node', {name: 'Node.js', desktop: null, icon: 'text-x-script-symbolic'}],
]);

function readText(path) {
    try {
        const [ok, bytes] = GLib.file_get_contents(path);
        if (!ok) return '';
        return new TextDecoder().decode(bytes);
    } catch {
        return '';
    }
}

function readInt(path) {
    const raw = readText(path).trim();
    if (!raw) return null;
    const n = Number.parseInt(raw, 10);
    return Number.isFinite(n) ? n : null;
}

function pushRing(arr, value) {
    arr.push(value);
    if (arr.length > HISTORY_LEN)
        arr.shift();
}

function prettyAppInfo(comm) {
    const clean = (comm || '').trim();
    const key = clean.toLowerCase();
    if (APP_ALIASES.has(key))
        return APP_ALIASES.get(key);
    for (const [aliasKey, info] of APP_ALIASES) {
        if (key.startsWith(aliasKey))
            return info;
    }
    const nice = clean
        .replace(/-(bin|stable|wrapped)$/i, '')
        .replace(/^org\.gnome\./i, '');
    const title = nice ? nice.charAt(0).toUpperCase() + nice.slice(1) : 'App';
    return {name: title, desktop: null, icon: 'application-x-executable-symbolic'};
}

export function formatBytesCompact(bytes) {
    if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
    if (bytes >= 1024 ** 4) return `${(bytes / (1024 ** 4)).toFixed(1)} TB`;
    if (bytes >= 1024 ** 3) return `${(bytes / (1024 ** 3)).toFixed(1)} GB`;
    if (bytes >= 1024 ** 2) return `${Math.round(bytes / (1024 ** 2))} MB`;
    if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
    return `${Math.round(bytes)} B`;
}

export function formatSpeed(bytesPerSec) {
    if (!Number.isFinite(bytesPerSec) || bytesPerSec < 1024)
        return `${Math.max(0, Math.round(bytesPerSec || 0))} B/s`;
    if (bytesPerSec < 1024 ** 2)
        return `${(bytesPerSec / 1024).toFixed(bytesPerSec < 10 * 1024 ? 1 : 0)} KB/s`;
    if (bytesPerSec < 1024 ** 3)
        return `${(bytesPerSec / (1024 ** 2)).toFixed(1)} MB/s`;
    return `${(bytesPerSec / (1024 ** 3)).toFixed(2)} GB/s`;
}

export function formatUptime(seconds) {
    const s = Math.max(0, Math.floor(seconds || 0));
    const days = Math.floor(s / 86400);
    const hrs = Math.floor((s % 86400) / 3600);
    const mins = Math.floor((s % 3600) / 60);
    if (days > 0) return `${days}d ${hrs}h`;
    if (hrs > 0) return `${hrs}h ${mins}m`;
    return `${mins}m`;
}

export class SystemService {
    constructor(onUpdate) {
        this._onUpdate = onUpdate;
        this._active = false;
        this._timerId = 0;
        this._tickCount = 0;
        this._destroyed = false;
        this._procCancel = null;
        this._diskCancel = null;
        this._nvCancel = null;

        this._prevCpu = null;
        this._prevNet = null;
        this._prevProcTicks = new Map();
        this._prevSysTicks = 0;

        this._meta = this._detectStaticMeta();
        this._sensors = this._detectSensors();

        this.state = {
            host: this._meta.host,
            osName: this._meta.osName,
            uptimeSec: 0,
            procCount: 0,

            cpuPct: 0,
            cpuTempC: null,
            cpuHistory: [],

            gpuAvailable: this._sensors.gpuType !== 'none',
            gpuLabel: this._sensors.gpuLabel,
            gpuPct: 0,
            gpuTempC: null,
            vramUsed: 0,
            vramTotal: 0,
            gpuHistory: [],

            ramPct: 0,
            ramUsed: 0,
            ramTotal: 0,
            swapUsed: 0,
            swapTotal: 0,
            ramHistory: [],

            netIface: '',
            netRxBps: 0,
            netTxBps: 0,
            rxHistory: [],
            txHistory: [],

            nvmeTempC: null,
            disks: [],
            apps: [],
        };
    }

    _detectStaticMeta() {
        const host = GLib.get_host_name() || 'Linux';
        let osName = 'Linux';
        const osRelease = readText('/etc/os-release');
        const mPretty = osRelease.match(/^PRETTY_NAME="?([^"\n]+)"?/m);
        const mName = osRelease.match(/^NAME="?([^"\n]+)"?/m);
        if (mPretty) osName = mPretty[1];
        else if (mName) osName = mName[1];
        return {host, osName};
    }

    _detectSensors() {
        const sensors = {
            cpuTempPath: null,
            gpuTempPath: null,
            nvmeTempPath: null,
            gpuType: 'none',
            gpuLabel: 'GPU',
            amdBusyPath: null,
            amdVramUsedPath: null,
            amdVramTotalPath: null,
            hasNvidiaSmi: Boolean(GLib.find_program_in_path('nvidia-smi')),
        };

        // Scan hwmon for CPU, AMD GPU, and NVMe temperature inputs
        try {
            const hwDir = Gio.File.new_for_path('/sys/class/hwmon');
            const iter = hwDir.enumerate_children('standard::name', Gio.FileQueryInfoFlags.NONE, null);
            let info;
            while ((info = iter.next_file(null)) !== null) {
                const base = `/sys/class/hwmon/${info.get_name()}`;
                const name = readText(`${base}/name`).trim().toLowerCase();
                const t1 = `${base}/temp1_input`;
                if (!GLib.file_test(t1, GLib.FileTest.IS_REGULAR))
                    continue;
                if (!sensors.cpuTempPath && (name === 'k10temp' || name === 'coretemp' || name === 'zenpower' || name === 'cpu_thermal' || name === 'acpitz'))
                    sensors.cpuTempPath = t1;
                if (!sensors.gpuTempPath && (name === 'amdgpu' || name === 'radeon' || name === 'nouveau' || name === 'xe' || name === 'i915'))
                    sensors.gpuTempPath = t1;
                if (!sensors.nvmeTempPath && name === 'nvme')
                    sensors.nvmeTempPath = t1;
            }
            iter.close(null);
        } catch {
            // Optional thermal sensors.
        }

        // Scan DRM cards for AMD GPU busy% and VRAM
        try {
            const drmDir = Gio.File.new_for_path('/sys/class/drm');
            const iter = drmDir.enumerate_children('standard::name', Gio.FileQueryInfoFlags.NONE, null);
            let info;
            while ((info = iter.next_file(null)) !== null) {
                const card = info.get_name();
                if (!/^card\d+$/.test(card)) continue;
                const dev = `/sys/class/drm/${card}/device`;
                const busy = `${dev}/gpu_busy_percent`;
                if (GLib.file_test(busy, GLib.FileTest.IS_REGULAR)) {
                    sensors.gpuType = 'amd';
                    sensors.gpuLabel = 'AMD GPU';
                    sensors.amdBusyPath = busy;
                    const vu = `${dev}/mem_info_vram_used`;
                    const vt = `${dev}/mem_info_vram_total`;
                    if (GLib.file_test(vu, GLib.FileTest.IS_REGULAR) && GLib.file_test(vt, GLib.FileTest.IS_REGULAR)) {
                        sensors.amdVramUsedPath = vu;
                        sensors.amdVramTotalPath = vt;
                    }
                    break;
                }
            }
            iter.close(null);
        } catch {
            // Optional DRM sysfs.
        }

        if (sensors.gpuType === 'none' && sensors.hasNvidiaSmi) {
            sensors.gpuType = 'nvidia';
            sensors.gpuLabel = 'NVIDIA GPU';
        }

        return sensors;
    }

    setActive(active) {
        if (this._destroyed) return;
        this._active = Boolean(active);
        if (this._active) {
            this._tick(true);
            if (!this._timerId) {
                this._timerId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, POLL_MS, () => {
                    if (!this._active || this._destroyed) {
                        this._timerId = 0;
                        return GLib.SOURCE_REMOVE;
                    }
                    this._tick(false);
                    return GLib.SOURCE_CONTINUE;
                });
            }
        } else {
            if (this._timerId) {
                GLib.Source.remove(this._timerId);
                this._timerId = 0;
            }
            this._procCancel?.cancel();
            this._diskCancel?.cancel();
            this._nvCancel?.cancel();
        }
    }

    _tick(immediate) {
        this._readCpu();
        this._readMem();
        this._readUptime();
        this._readNet();
        this._readTempsAndAmdGpu();

        if (this._sensors.gpuType === 'nvidia')
            this._pollNvidiaAsync();

        this._pollProcsAsync();
        if (immediate || this._tickCount % DISK_POLL_EVERY === 0 || !this.state.disks.length)
            this._pollDisksAsync();

        this._tickCount += 1;
        this._onUpdate?.(this.state);
    }

    _readCpu() {
        const line = readText('/proc/stat').split('\n')[0] || '';
        const nums = line.trim().split(/\s+/).slice(1).map(Number);
        if (nums.length < 4) return;
        const idle = (nums[3] || 0) + (nums[4] || 0);
        const total = nums.reduce((a, b) => a + (Number.isFinite(b) ? b : 0), 0);

        let pct = this.state.cpuPct;
        if (this._prevCpu) {
            const dTotal = total - this._prevCpu.total;
            const dIdle = idle - this._prevCpu.idle;
            if (dTotal > 0)
                pct = Math.max(0, Math.min(100, ((dTotal - dIdle) / dTotal) * 100));
        }
        this._prevCpu = {idle, total};
        this.state.cpuPct = pct;
        pushRing(this.state.cpuHistory, pct);
    }

    _readMem() {
        const text = readText('/proc/meminfo');
        if (!text) return;
        const kv = {};
        for (const line of text.split('\n')) {
            const m = line.match(/^([A-Za-z_]+):\s+(\d+)/);
            if (m) kv[m[1]] = Number(m[2]) * 1024;
        }
        const total = kv.MemTotal || 0;
        const avail = kv.MemAvailable ?? (kv.MemFree || 0);
        const used = Math.max(0, total - avail);
        const swapTotal = kv.SwapTotal || 0;
        const swapUsed = Math.max(0, swapTotal - (kv.SwapFree || 0));
        const pct = total > 0 ? Math.max(0, Math.min(100, (used / total) * 100)) : 0;

        this.state.ramTotal = total;
        this.state.ramUsed = used;
        this.state.ramPct = pct;
        this.state.swapTotal = swapTotal;
        this.state.swapUsed = swapUsed;
        pushRing(this.state.ramHistory, pct);
    }

    _readUptime() {
        const raw = readText('/proc/uptime').trim().split(/\s+/)[0];
        const sec = Number.parseFloat(raw);
        if (Number.isFinite(sec))
            this.state.uptimeSec = sec;
    }

    _readNet() {
        const text = readText('/proc/net/dev');
        if (!text) return;
        let rxTotal = 0;
        let txTotal = 0;
        let bestIface = '';
        let bestBytes = -1;

        for (const line of text.split('\n').slice(2)) {
            const colon = line.indexOf(':');
            if (colon < 0) continue;
            const iface = line.slice(0, colon).trim();
            if (!iface || iface === 'lo' || iface.startsWith('veth') || iface.startsWith('docker') || iface.startsWith('br-'))
                continue;
            const cols = line.slice(colon + 1).trim().split(/\s+/).map(Number);
            const rx = cols[0] || 0;
            const tx = cols[8] || 0;
            rxTotal += rx;
            txTotal += tx;
            if (rx + tx > bestBytes) {
                bestBytes = rx + tx;
                bestIface = iface;
            }
        }

        const nowMs = GLib.get_monotonic_time() / 1000;
        let rxBps = 0;
        let txBps = 0;
        if (this._prevNet) {
            const dt = (nowMs - this._prevNet.ts) / 1000;
            if (dt > 0.1) {
                rxBps = Math.max(0, (rxTotal - this._prevNet.rx) / dt);
                txBps = Math.max(0, (txTotal - this._prevNet.tx) / dt);
            }
        }
        this._prevNet = {rx: rxTotal, tx: txTotal, ts: nowMs};
        this.state.netIface = bestIface || 'eth';
        this.state.netRxBps = rxBps;
        this.state.netTxBps = txBps;
        pushRing(this.state.rxHistory, rxBps);
        pushRing(this.state.txHistory, txBps);
    }

    _readTempsAndAmdGpu() {
        const s = this._sensors;
        if (s.cpuTempPath) {
            const mc = readInt(s.cpuTempPath);
            if (mc !== null) this.state.cpuTempC = Math.round(mc / 1000);
        }
        if (s.gpuTempPath) {
            const mc = readInt(s.gpuTempPath);
            if (mc !== null) this.state.gpuTempC = Math.round(mc / 1000);
        }
        if (s.nvmeTempPath) {
            const mc = readInt(s.nvmeTempPath);
            if (mc !== null) this.state.nvmeTempC = Math.round(mc / 1000);
        }
        if (s.gpuType === 'amd' && s.amdBusyPath) {
            const busy = readInt(s.amdBusyPath);
            if (busy !== null) {
                this.state.gpuPct = Math.max(0, Math.min(100, busy));
                pushRing(this.state.gpuHistory, this.state.gpuPct);
            }
            if (s.amdVramUsedPath && s.amdVramTotalPath) {
                const u = readInt(s.amdVramUsedPath);
                const t = readInt(s.amdVramTotalPath);
                if (u !== null && t !== null) {
                    this.state.vramUsed = u;
                    this.state.vramTotal = t;
                }
            }
        }
    }

    _pollNvidiaAsync() {
        this._nvCancel?.cancel();
        this._nvCancel = new Gio.Cancellable();
        const cancel = this._nvCancel;
        try {
            const proc = Gio.Subprocess.new(
                ['nvidia-smi', '--query-gpu=utilization.gpu,memory.used,memory.total,temperature.gpu', '--format=csv,noheader,nounits'],
                Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE
            );
            proc.communicate_utf8_async(null, cancel, (p, res) => {
                if (cancel.is_cancelled() || this._destroyed) return;
                try {
                    const [, out] = p.communicate_utf8_finish(res);
                    const parts = (out || '').trim().split('\n')[0]?.split(',').map(v => Number.parseFloat(v.trim()));
                    if (parts && parts.length >= 4 && Number.isFinite(parts[0])) {
                        this.state.gpuAvailable = true;
                        this.state.gpuPct = Math.max(0, Math.min(100, parts[0]));
                        this.state.vramUsed = (parts[1] || 0) * 1024 * 1024;
                        this.state.vramTotal = (parts[2] || 0) * 1024 * 1024;
                        if (Number.isFinite(parts[3]))
                            this.state.gpuTempC = Math.round(parts[3]);
                        pushRing(this.state.gpuHistory, this.state.gpuPct);
                        this._onUpdate?.(this.state);
                    }
                } catch {
                    // Ignore transient nvidia-smi errors.
                }
            });
        } catch {
            // Ignore.
        }
    }

    _pollProcsAsync() {
        this._procCancel?.cancel();
        this._procCancel = new Gio.Cancellable();
        const cancel = this._procCancel;

        const sysTotal = this._prevCpu?.total || 0;
        const sysDelta = this._prevSysTicks > 0 ? Math.max(1, sysTotal - this._prevSysTicks) : 0;

        try {
            const proc = Gio.Subprocess.new(
                ['bash', '-c', `awk '${PROC_AWK}' /proc/[0-9]*/stat 2>/dev/null`],
                Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE
            );
            proc.communicate_utf8_async(null, cancel, (p, res) => {
                if (cancel.is_cancelled() || this._destroyed) return;
                try {
                    const [, out] = p.communicate_utf8_finish(res);
                    if (!out) return;
                    const nextMap = new Map();
                    const grouped = new Map();
                    let totalProcs = 0;

                    for (const line of out.split('\n')) {
                        if (!line) continue;
                        const parts = line.split('\t');
                        if (parts[0] === '__TOTAL__') {
                            totalProcs = Number.parseInt(parts[1], 10) || 0;
                            continue;
                        }
                        if (parts.length < 4) continue;
                        const pidKey = parts[0];
                        const comm = parts[1];
                        const ticks = Number.parseInt(parts[2], 10) || 0;
                        const rssPages = Number.parseInt(parts[3], 10) || 0;
                        const rssBytes = rssPages * PAGE_BYTES;

                        nextMap.set(pidKey, ticks);
                        let cpuPct = 0;
                        if (sysDelta > 0 && this._prevProcTicks.has(pidKey)) {
                            const d = Math.max(0, ticks - this._prevProcTicks.get(pidKey));
                            cpuPct = Math.min(100, (d / sysDelta) * 100);
                        }

                        const app = prettyAppInfo(comm);
                        const gKey = app.name;
                        const cur = grouped.get(gKey) ?? {
                            name: app.name,
                            desktop: app.desktop,
                            icon: app.icon,
                            cpuPct: 0,
                            rssBytes: 0,
                            count: 0,
                        };
                        cur.cpuPct += cpuPct;
                        cur.rssBytes += rssBytes;
                        cur.count += 1;
                        grouped.set(gKey, cur);
                    }

                    this._prevProcTicks = nextMap;
                    this._prevSysTicks = sysTotal;
                    if (totalProcs > 0)
                        this.state.procCount = totalProcs;
                    this.state.apps = [...grouped.values()];
                    this._onUpdate?.(this.state);
                } catch {
                    // Ignore transient proc read errors.
                }
            });
        } catch {
            // Ignore.
        }
    }

    _pollDisksAsync() {
        this._diskCancel?.cancel();
        this._diskCancel = new Gio.Cancellable();
        const cancel = this._diskCancel;
        try {
            const proc = Gio.Subprocess.new(
                ['df', '-B1', '-P', '-x', 'tmpfs', '-x', 'devtmpfs', '-x', 'squashfs', '-x', 'efivarfs', '-x', 'overlay', '-x', 'devpts', '-x', 'proc', '-x', 'sysfs'],
                Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE
            );
            proc.communicate_utf8_async(null, cancel, (p, res) => {
                if (cancel.is_cancelled() || this._destroyed) return;
                try {
                    const [, out] = p.communicate_utf8_finish(res);
                    if (!out) return;
                    const byDev = new Map();
                    for (const line of out.split('\n').slice(1)) {
                        const cols = line.trim().split(/\s+/);
                        if (cols.length < 6) continue;
                        const dev = cols[0];
                        if (!dev.startsWith('/dev/')) continue;
                        const total = Number.parseInt(cols[1], 10) || 0;
                        const used = Number.parseInt(cols[2], 10) || 0;
                        const avail = Number.parseInt(cols[3], 10) || 0;
                        const mount = cols.slice(5).join(' ');
                        // Skip tiny EFI / boot partitions (< 2 GiB)
                        if (total < 2 * 1024 ** 3 || mount.startsWith('/boot'))
                            continue;

                        const existing = byDev.get(dev);
                        // Prefer '/' mountpoint over btrfs subvolume mounts like /var/log
                        if (!existing || mount === '/' || (existing.mount !== '/' && mount.length < existing.mount.length)) {
                            const label = mount === '/'
                                ? 'Sistema'
                                : (mount.split('/').filter(Boolean).pop() || mount);
                            const pct = total > 0 ? Math.max(0, Math.min(100, (used / total) * 100)) : 0;
                            byDev.set(dev, {dev, mount, label, total, used, avail, pct});
                        }
                    }
                    const disks = [...byDev.values()].sort((a, b) => {
                        if (a.mount === '/') return -1;
                        if (b.mount === '/') return 1;
                        return b.total - a.total;
                    });
                    this.state.disks = disks.slice(0, 3);
                    this._onUpdate?.(this.state);
                } catch {
                    // Ignore transient df errors.
                }
            });
        } catch {
            // Ignore.
        }
    }

    destroy() {
        this._destroyed = true;
        this.setActive(false);
        this._onUpdate = null;
    }
}
