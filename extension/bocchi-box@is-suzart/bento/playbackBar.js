import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import St from 'gi://St';
import {Slider} from 'resource:///org/gnome/shell/ui/slider.js';

import {drawPlaybackWave, TRACK_PADDING} from './playbackWave.js';

// Independently installed extensions load independent copies of this module.
const moduleId = GLib.compute_checksum_for_string(GLib.ChecksumType.SHA256, import.meta.url, -1).slice(0, 16);
const WaveSlider = GObject.registerClass({GTypeName: `BocchiWaveSlider_${moduleId}`},
class WaveSlider extends Slider {
    _init(width, wave) {
        super._init(0);
        this._wave = wave;
        this.set_width(width);
        this.set_height(26);
        this.x_expand = false;
        this.set_text_direction(Clutter.TextDirection.LTR);
        this.set_style(`-slider-handle-radius: ${TRACK_PADDING}px;`);
        this.accessible_name = 'Posição de reprodução';
        this.connect('key-focus-in', () => this.queue_repaint());
        this.connect('key-focus-out', () => this.queue_repaint());
    }

    vfunc_repaint() {
        if (this._wave)
            drawPlaybackWave(this, this._wave);
    }
});

export class PlaybackBar {
    constructor({width, styleClass, timeClass, accent, onSeek}) {
        this._onSeek = onSeek;
        this._wave = {accent, phase: 0, playing: false};
        this._track = null;
        this._visible = false;
        this._timer = 0;
        this._interval = 0;
        this._updating = false;
        this._drag = null;
        this._settings = St.Settings.get();
        this.actor = new St.BoxLayout({
            style_class: styleClass,
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
        });

        this._elapsed = new St.Label({text: '0:00', style_class: timeClass});
        this._duration = new St.Label({text: '--:--', style_class: timeClass});
        this.slider = new WaveSlider(width, this._wave);
        for (const child of [this._elapsed, this.slider, this._duration])
            this.actor.add_child(child);

        this.slider.connect('drag-begin', () => {
            this._drag = {key: this._track?.key, value: this.slider.value};
        });
        this.slider.connect('notify::value', () => {
            if (this._updating)
                return;
            if (this._drag) {
                this._drag.value = this.slider.value;
                if (this._track && this._drag.key === this._track.key)
                    this._showElapsed(this.slider.value * this._track.duration);
            } else {
                this._seek(this.slider.value);
            }
        });
        this.slider.connect('drag-end', () => {
            const drag = this._drag;
            this._drag = null;
            if (drag && drag.key === this._track?.key)
                this._seek(drag.value);
            this._refresh();
        });
        this._settingsId = this._settings.connect('notify::enable-animations', () => {
            this._refresh();
            this._syncTimer();
        });
        this.update(null);
    }

    setAccent(accent) {
        this._wave.accent = accent;
        this.slider.queue_repaint();
    }

    setVisible(visible) {
        this._visible = visible;
        if (!visible && this._drag)
            this._drag.key = null;
        this._refresh();
        this._syncTimer();
    }

    update(track) {
        if (this._drag && this._track?.key !== track?.key)
            this._drag.key = null;
        this._track = track;
        this._duration.text = track?.duration > 0 ? formatTime(track.duration) : '--:--';
        const seekable = Boolean(track?.seekable && track.duration > 0);
        this.slider.reactive = seekable;
        this.slider.can_focus = seekable;
        this._refresh();
        this._syncTimer();
    }

    _seek(ratio) {
        if (this._track?.seekable && this._track.duration > 0)
            this._onSeek(ratio * this._track.duration);
    }

    _showElapsed(position) {
        this._elapsed.text = formatTime(position);
    }

    _refresh() {
        const track = this._track;
        this._wave.playing = Boolean(track?.playing && track.duration > 0 && this._settings.enable_animations);
        if (!this._wave.playing)
            this._wave.phase = 0;
        if (!this._drag || this._drag.key !== track?.key) {
            const position = track?.readPosition() ?? 0;
            this._showElapsed(position);
            this._updating = true;
            this.slider.value = track?.duration > 0 ? position / track.duration : 0;
            this._updating = false;
        }
        this.slider.queue_repaint();
    }

    _syncTimer() {
        const interval = this._visible && this._track?.playing
            ? (this._wave.playing ? 42 : 250)
            : 0;
        if (interval === this._interval)
            return;
        if (this._timer)
            GLib.Source.remove(this._timer);
        this._interval = interval;
        this._timer = interval ? GLib.timeout_add(GLib.PRIORITY_DEFAULT, interval, () => {
            if (this._wave.playing)
                this._wave.phase = (this._wave.phase + 0.16) % (Math.PI * 200);
            this._refresh();
            return GLib.SOURCE_CONTINUE;
        }) : 0;
    }

    destroy() {
        this.setVisible(false);
        this._settings.disconnect(this._settingsId);
        this.actor.destroy();
    }
}
function formatTime(us) {
    const totalSec = Math.max(0, Math.floor((us || 0) / 1_000_000));
    const hrs = Math.floor(totalSec / 3600);
    const mins = Math.floor((totalSec % 3600) / 60);
    const secs = totalSec % 60;
    const pad = n => String(n).padStart(2, '0');
    return hrs > 0 ? `${hrs}:${pad(mins)}:${pad(secs)}` : `${mins}:${pad(secs)}`;
}

