import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gvc from 'gi://Gvc';
import Shell from 'gi://Shell';

const MAX_VU_MONITORS = 6;
const VU_CHUNK_BYTES = 64; // 32 s16le samples @ 200 Hz (~160 ms window, sub-40 ms latency chunks)

function shortDeviceLabel(desc, origin) {
    const cleanDesc = (desc || '').trim();
    const cleanOrigin = (origin || '').trim();
    if (/^(speaker|alto-falante|built-in audio)/i.test(cleanDesc))
        return 'Alto-falante';
    if (cleanOrigin && !/(high definition audio|pci|built-in|internal|hda|alc\d+)/i.test(cleanOrigin))
        return cleanOrigin;
    return cleanDesc || cleanOrigin || 'Saída';
}

function cleanAppLabel(stream, isEvent = false) {
    const rawName = (stream.name || '').trim();
    const rawDesc = (stream.description || '').trim();

    if (isEvent)
        return {title: 'Sons do sistema', subtitle: ''};

    // Turn "PipeWire ALSA [ytm-rs]" into title "ytm-rs"
    const bracketMatch = rawName.match(/^PipeWire\s+ALSA\s+\[(.+)\]$/i);
    if (bracketMatch)
        return {title: bracketMatch[1].trim(), subtitle: 'PipeWire ALSA'};

    const title = rawName || rawDesc || 'Aplicativo';
    const subtitle = rawDesc && rawDesc !== title && !/^(alsa playback|playback|audio stream)$/i.test(rawDesc)
        ? rawDesc
        : '';
    return {title, subtitle};
}

function resolveStreamGIcon(stream) {
    const appId = stream.application_id;
    if (appId) {
        const appSys = Shell.AppSystem.get_default();
        const app = appSys.lookup_app(appId.endsWith('.desktop') ? appId : `${appId}.desktop`);
        if (app?.get_icon())
            return app.get_icon();
    }
    const iconName = stream.icon_name;
    if (iconName && iconName !== 'application-x-executable' && iconName !== 'audio-card')
        return new Gio.ThemedIcon({name: iconName});

    const lower = `${stream.name || ''} ${stream.description || ''}`.toLowerCase();
    if (lower.includes('discord') || lower.includes('vesktop'))
        return new Gio.ThemedIcon({name: 'audio-headset-symbolic'});
    if (lower.includes('firefox') || lower.includes('vivaldi') || lower.includes('chrome') || lower.includes('brave'))
        return new Gio.ThemedIcon({name: 'web-browser-symbolic'});
    if (lower.includes('ytm') || lower.includes('spotify') || lower.includes('music'))
        return new Gio.ThemedIcon({name: 'audio-x-generic-symbolic'});
    return new Gio.ThemedIcon({name: 'multimedia-volume-control-symbolic'});
}

function deviceIconName(desc, origin, gicon) {
    const text = `${desc || ''} ${origin || ''}`.toLowerCase();
    if (text.includes('handsfree') || text.includes('headset'))
        return 'audio-headset-symbolic';
    if (text.includes('fone') || text.includes('headphone') || text.includes('buds') || text.includes('airpod'))
        return 'audio-headphones-symbolic';
    if (text.includes('hdmi') || text.includes('displayport'))
        return 'video-display-symbolic';
    if (text.includes('speaker') || text.includes('alto-falante'))
        return 'audio-speakers-symbolic';
    if (gicon instanceof Gio.ThemedIcon) {
        const names = gicon.get_names();
        const sym = names?.find(n => n.endsWith('-symbolic'));
        if (sym)
            return sym;
    }
    return 'audio-speakers-symbolic';
}

export class VuMonitor {
    constructor(onLevel) {
        this._onLevel = onLevel;
        this._active = new Map(); // streamIndex -> {proc, cancellable, stream, level}
        this._hasParec = Boolean(GLib.find_program_in_path('parec'));
    }

    sync(streamIndices) {
        if (!this._hasParec)
            return;
        const desired = new Set(streamIndices.slice(0, MAX_VU_MONITORS));

        for (const [idx] of this._active) {
            if (!desired.has(idx))
                this._stopOne(idx);
        }
        for (const idx of desired) {
            if (!this._active.has(idx))
                this._startOne(idx);
        }
    }

    stopAll() {
        for (const idx of [...this._active.keys()])
            this._stopOne(idx);
    }

    _startOne(streamIndex) {
        try {
            const proc = new Gio.Subprocess({
                argv: [
                    'parec',
                    `--monitor-stream=${streamIndex}`,
                    '--format=s16le',
                    '--rate=200',
                    '--channels=1',
                    '--raw',
                    '--latency-msec=40',
                ],
                flags: Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE,
            });
            proc.init(null);
            const stdout = proc.get_stdout_pipe();
            if (!stdout) {
                proc.force_exit();
                return;
            }
            const entry = {
                proc,
                stdout,
                cancellable: new Gio.Cancellable(),
                level: 0,
            };
            this._active.set(streamIndex, entry);
            this._readNext(streamIndex, entry);
        } catch {
            // parec unavailable or stream already ended.
        }
    }

    _readNext(streamIndex, entry) {
        if (entry.cancellable.is_cancelled() || this._active.get(streamIndex) !== entry)
            return;
        entry.stdout.read_bytes_async(
            VU_CHUNK_BYTES,
            GLib.PRIORITY_DEFAULT_IDLE,
            entry.cancellable,
            (pipe, res) => {
                if (entry.cancellable.is_cancelled() || this._active.get(streamIndex) !== entry)
                    return;
                try {
                    const gbytes = pipe.read_bytes_finish(res);
                    if (!gbytes || gbytes.get_size() === 0) {
                        this._stopOne(streamIndex);
                        this._onLevel(streamIndex, 0);
                        return;
                    }
                    const data = gbytes.get_data();
                    let peak = 0;
                    for (let i = 0; i + 1 < data.length; i += 2) {
                        let sample = data[i] | (data[i + 1] << 8);
                        if (sample >= 0x8000)
                            sample -= 0x10000;
                        const abs = Math.abs(sample);
                        if (abs > peak)
                            peak = abs;
                    }
                    const norm = Math.min(1, Math.sqrt(peak / 32768) * 1.12);
                    // Fast attack, smooth decay for natural VU feel
                    entry.level = norm >= entry.level
                        ? norm
                        : entry.level * 0.62 + norm * 0.38;
                    if (entry.level < 0.015)
                        entry.level = 0;
                    this._onLevel(streamIndex, entry.level);
                    this._readNext(streamIndex, entry);
                } catch {
                    this._stopOne(streamIndex);
                }
            }
        );
    }

    _stopOne(streamIndex) {
        const entry = this._active.get(streamIndex);
        if (!entry)
            return;
        this._active.delete(streamIndex);
        entry.cancellable.cancel();
        try {
            entry.stdout.close(null);
        } catch {
            // Ignore close errors.
        }
        try {
            entry.proc.force_exit();
        } catch {
            // Ignore exit errors.
        }
    }

    destroy() {
        this.stopAll();
    }
}

export class AudioBackend {
    constructor(control, onChanged) {
        this._control = control;
        this._onChanged = onChanged;
        this._routing = new Map(); // sinkInputIndex -> sinkIndex
        this._pactlCancel = null;
        this._hasPactl = Boolean(GLib.find_program_in_path('pactl'));
        this._signals = [];

        if (this._control) {
            for (const sig of [
                'stream-added',
                'stream-removed',
                'stream-changed',
                'default-sink-changed',
                'output-added',
                'output-removed',
                'active-output-update',
            ]) {
                this._signals.push(
                    this._control.connect(sig, () => this._onChanged?.())
                );
            }
        }
    }

    get control() {
        return this._control;
    }

    getMaxNorm() {
        return this._control?.get_vol_max_norm() || 65536;
    }

    getMaxAmplified() {
        return this._control?.get_vol_max_amplified() || 98304;
    }

    getDefaultSinkIndex() {
        return this._control?.get_default_sink()?.index ?? -1;
    }

    getAppStreams() {
        if (!this._control || this._control.get_state() !== Gvc.MixerControlState.READY)
            return [];

        const isStreamEvent = s => (typeof s.is_event_stream === 'function'
            ? s.is_event_stream()
            : Boolean(s.is_event_stream));
        const isStreamVirtual = s => (typeof s.is_virtual === 'function'
            ? s.is_virtual()
            : Boolean(s.is_virtual));

        const inputs = this._control.get_sink_inputs()
            .filter(s => s && !isStreamVirtual(s) && !isStreamEvent(s) && s.index > 0);

        inputs.sort((a, b) => a.id - b.id);

        const eventStream = this._control.get_event_sink_input();
        const result = inputs.map(stream => this._wrapStream(stream, false));
        if (eventStream && !isStreamVirtual(eventStream))
            result.push(this._wrapStream(eventStream, true));
        return result;
    }

    _wrapStream(stream, isEvent = false) {
        const {title, subtitle} = cleanAppLabel(stream, isEvent);
        return {
            stream,
            id: stream.id,
            index: stream.index,
            title,
            subtitle,
            isEvent: Boolean(isEvent || stream.index <= 0),
            gicon: isEvent
                ? new Gio.ThemedIcon({name: 'preferences-desktop-notifications-symbolic'})
                : resolveStreamGIcon(stream),
            sinkIndex: this._routing.get(stream.index) ?? this.getDefaultSinkIndex(),
        };
    }

    getLiveOutputs(outputSlider) {
        if (!this._control || !outputSlider?._deviceItems)
            return [];
        const defaultSinkIndex = this.getDefaultSinkIndex();
        const seenSinks = new Set();
        const outputs = [];

        for (const [deviceId] of outputSlider._deviceItems) {
            const dev = this._control.lookup_output_id(deviceId);
            if (!dev)
                continue;
            const stream = this._control.get_stream_from_device(dev);
            if (!stream || seenSinks.has(stream.index))
                continue;
            seenSinks.add(stream.index);
            outputs.push({
                deviceId,
                sinkIndex: stream.index,
                label: shortDeviceLabel(dev.description, dev.origin),
                fullName: dev.origin ? `${dev.description} – ${dev.origin}` : dev.description,
                iconName: deviceIconName(dev.description, dev.origin, dev.get_gicon()),
                isDefault: stream.index === defaultSinkIndex,
            });
        }
        return outputs;
    }

    setStreamVolume(stream, normalized, maxNorm) {
        if (!stream)
            return;
        const raw = Math.round(Math.max(0, normalized) * (maxNorm || this.getMaxNorm()));
        const prevMuted = stream.is_muted;
        if (raw < 1) {
            stream.set_volume(0);
            if (!prevMuted)
                stream.change_is_muted(true);
            stream.push_volume();
        } else {
            stream.set_volume(raw);
            if (prevMuted)
                stream.change_is_muted(false);
            stream.push_volume();
        }
    }

    toggleMute(stream) {
        if (!stream)
            return;
        const muted = stream.is_muted;
        if (muted && stream.volume === 0) {
            stream.set_volume(Math.round(0.25 * this.getMaxNorm()));
            stream.push_volume();
        }
        stream.change_is_muted(!muted);
    }

    refreshRouting(onDone) {
        if (!this._hasPactl) {
            onDone?.();
            return;
        }
        this._pactlCancel?.cancel();
        this._pactlCancel = new Gio.Cancellable();
        const cancel = this._pactlCancel;
        try {
            const proc = new Gio.Subprocess({
                argv: ['pactl', '--format=json', 'list', 'sink-inputs'],
                flags: Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE,
            });
            proc.init(cancel);
            proc.communicate_utf8_async(null, cancel, (p, res) => {
                if (cancel.is_cancelled())
                    return;
                try {
                    const [, stdout] = p.communicate_utf8_finish(res);
                    if (stdout) {
                        const list = JSON.parse(stdout);
                        if (Array.isArray(list)) {
                            this._routing.clear();
                            for (const item of list) {
                                if (Number.isInteger(item?.index) && Number.isInteger(item?.sink))
                                    this._routing.set(item.index, item.sink);
                            }
                        }
                    }
                } catch {
                    // Ignore transient pactl parse issues.
                }
                onDone?.();
            });
        } catch {
            onDone?.();
        }
    }

    moveStreamToSink(streamIndex, sinkIndex, onDone) {
        if (!this._hasPactl || !Number.isInteger(streamIndex) || !Number.isInteger(sinkIndex))
            return;
        this._routing.set(streamIndex, sinkIndex);
        try {
            const proc = new Gio.Subprocess({
                argv: ['pactl', 'move-sink-input', String(streamIndex), String(sinkIndex)],
                flags: Gio.SubprocessFlags.STDERR_SILENCE,
            });
            proc.init(null);
            proc.wait_check_async(null, (_p, res) => {
                try {
                    _p.wait_check_finish(res);
                } catch {
                    // Stream may have ended.
                }
                this.refreshRouting(onDone);
            });
        } catch {
            onDone?.();
        }
    }

    destroy() {
        this._pactlCancel?.cancel();
        this._pactlCancel = null;
        if (this._control) {
            for (const id of this._signals)
                this._control.disconnect(id);
        }
        this._signals = [];
        this._routing.clear();
        this._control = null;
    }
}
