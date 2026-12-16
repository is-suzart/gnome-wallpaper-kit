import Cairo from 'gi://cairo';
import Clutter from 'gi://Clutter';
import GdkPixbuf from 'gi://GdkPixbuf';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Pango from 'gi://Pango';
import Soup from 'gi://Soup?version=3.0';
import St from 'gi://St';
import {contrastOnHex, hexToRgb, hexToRgbaCss} from './palette.js';

const HERO_W = 636;
const HERO_H = 354;
const COVER_SIZE = 114;
const WAVE_W = 392;
const WAVE_H = 26;

function roundedRect(cr, x, y, w, h, r) {
    const rad = Math.min(r, w / 2, h / 2);
    cr.newSubPath();
    cr.arc(x + w - rad, y + rad, rad, -Math.PI / 2, 0);
    cr.arc(x + w - rad, y + h - rad, rad, 0, Math.PI / 2);
    cr.arc(x + rad, y + h - rad, rad, Math.PI / 2, Math.PI);
    cr.arc(x + rad, y + rad, rad, Math.PI, Math.PI * 1.5);
    cr.closePath();
}

function formatTime(us) {
    const totalSec = Math.max(0, Math.floor((us || 0) / 1_000_000));
    const hrs = Math.floor(totalSec / 3600);
    const mins = Math.floor((totalSec % 3600) / 60);
    const secs = totalSec % 60;
    const pad = n => String(n).padStart(2, '0');
    return hrs > 0 ? `${hrs}:${pad(mins)}:${pad(secs)}` : `${mins}:${pad(secs)}`;
}

function playerIconName(player) {
    const id = `${player.desktopEntry} ${player.identity} ${player.busName}`.toLowerCase();
    if (id.includes('spotify')) return 'audio-x-generic-symbolic';
    if (id.includes('firefox') || id.includes('chrome') || id.includes('vivaldi') || id.includes('brave'))
        return 'web-browser-symbolic';
    if (id.includes('vlc') || id.includes('mpv') || id.includes('celluloid'))
        return 'video-x-generic-symbolic';
    return 'multimedia-player-symbolic';
}

export class MediaView {
    constructor(mpris, palette) {
        this._mpris = mpris;
        this._palette = palette;
        this._visible = false;
        this._phase = 0;
        this._tickId = 0;
        this._artUrlLoaded = '';
        this._bgSurface = null;
        this._coverSurface = null;
        this._artCancel = null;
        this._soup = new Soup.Session({timeout: 8});
        this._cacheDir = GLib.build_filenamev([GLib.get_user_cache_dir(), 'bocchi-island', 'art']);
        GLib.mkdir_with_parents(this._cacheDir, 0o700);

        this.actor = new St.Widget({
            style_class: 'bi-media-hero',
            layout_manager: new Clutter.BinLayout(),
            width: HERO_W,
            height: HERO_H,
            clip_to_allocation: true,
        });

        // Layer 0: Blurred album-art backdrop + gradient scrim (Cairo, perfectly rounded)
        this._bgCanvas = new St.DrawingArea({
            width: HERO_W,
            height: HERO_H,
            x_expand: true,
            y_expand: true,
        });
        this._bgCanvas.connect('repaint', area => this._drawBackdrop(area));
        this.actor.add_child(this._bgCanvas);

        // Layer 1: Main content layout (centered player + right-side player switcher)
        const overlay = new St.Widget({
            layout_manager: new Clutter.BinLayout(),
            x_expand: true,
            y_expand: true,
        });
        this.actor.add_child(overlay);

        this._playerBox = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            style_class: 'bi-media-content',
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
            x_expand: true,
            y_expand: true,
        });
        overlay.add_child(this._playerBox);

        // Circular album art (Cairo for razor-sharp circle + accent ring)
        this._coverCanvas = new St.DrawingArea({
            width: COVER_SIZE + 12,
            height: COVER_SIZE + 12,
            x_align: Clutter.ActorAlign.CENTER,
        });
        this._coverCanvas.connect('repaint', area => this._drawCover(area));
        this._playerBox.add_child(this._coverCanvas);

        this._titleLabel = new St.Label({
            text: '',
            style_class: 'bi-media-title',
            x_align: Clutter.ActorAlign.CENTER,
        });
        this._titleLabel.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        this._playerBox.add_child(this._titleLabel);

        this._artistLabel = new St.Label({
            text: '',
            style_class: 'bi-media-artist',
            x_align: Clutter.ActorAlign.CENTER,
        });
        this._artistLabel.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        this._playerBox.add_child(this._artistLabel);

        this._albumLabel = new St.Label({
            text: '',
            style_class: 'bi-media-album',
            x_align: Clutter.ActorAlign.CENTER,
        });
        this._albumLabel.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        this._playerBox.add_child(this._albumLabel);

        // Wavy progress bar row: elapsed | wave | total
        const progressRow = new St.BoxLayout({
            style_class: 'bi-media-progress-row',
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._elapsedLabel = new St.Label({text: '0:00', style_class: 'bi-media-time'});
        this._durationLabel = new St.Label({text: '0:00', style_class: 'bi-media-time'});

        this._waveCanvas = new St.DrawingArea({
            width: WAVE_W,
            height: WAVE_H,
            reactive: true,
            track_hover: true,
        });
        this._waveCanvas.connect('repaint', area => this._drawWave(area));
        const seekClick = new Clutter.ClickGesture();
        seekClick.connect('recognize', () => {
            const player = this._mpris.activePlayer;
            if (!player || !player.canSeek || player.lengthUs <= 0)
                return;
            const {x} = seekClick.get_coords_abs();
            const [wx] = this._waveCanvas.get_transformed_position();
            const [ww] = this._waveCanvas.get_transformed_size();
            if (ww <= 0) return;
            const ratio = Math.min(1, Math.max(0, (x - wx) / ww));
            player.seekTo(ratio * player.lengthUs);
            this._waveCanvas.queue_repaint();
        });
        this._waveCanvas.add_action(seekClick);

        progressRow.add_child(this._elapsedLabel);
        progressRow.add_child(this._waveCanvas);
        progressRow.add_child(this._durationLabel);
        this._playerBox.add_child(progressRow);

        // Transport controls
        const controls = new St.BoxLayout({
            style_class: 'bi-media-controls',
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._shuffleBtn = this._makeCtrlBtn('media-playlist-shuffle-symbolic', 'Aleatório',
            () => this._mpris.activePlayer?.toggleShuffle());
        this._prevBtn = this._makeCtrlBtn('media-skip-backward-symbolic', 'Anterior',
            () => this._mpris.activePlayer?.previous());

        this._playIcon = new St.Icon({icon_name: 'media-playback-start-symbolic', icon_size: 22});
        this._playBtn = new St.Button({
            style_class: 'bi-media-play-btn',
            can_focus: true,
            accessible_name: 'Reproduzir ou pausar',
            child: this._playIcon,
        });
        this._playBtn.connect('clicked', () => this._mpris.activePlayer?.playPause());

        this._nextBtn = this._makeCtrlBtn('media-skip-forward-symbolic', 'Próxima',
            () => this._mpris.activePlayer?.next());
        this._loopIcon = new St.Icon({icon_name: 'media-playlist-repeat-symbolic', icon_size: 16});
        this._loopBtn = new St.Button({
            style_class: 'bi-media-ctrl-btn',
            can_focus: true,
            accessible_name: 'Repetir',
            child: this._loopIcon,
        });
        this._loopBtn.connect('clicked', () => this._mpris.activePlayer?.cycleLoop());

        for (const btn of [this._shuffleBtn, this._prevBtn, this._playBtn, this._nextBtn, this._loopBtn])
            controls.add_child(btn);
        this._playerBox.add_child(controls);

        // Empty state
        this._emptyBox = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            style_class: 'bi-media-empty',
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
            x_expand: true,
            y_expand: true,
            visible: false,
        });
        this._emptyIcon = new St.Icon({
            icon_name: 'audio-x-generic-symbolic',
            icon_size: 46,
            style_class: 'bi-media-empty-icon',
            x_align: Clutter.ActorAlign.CENTER,
        });
        this._emptyBox.add_child(this._emptyIcon);
        this._emptyBox.add_child(new St.Label({
            text: 'Nenhuma mídia tocando',
            style_class: 'bi-media-title',
            x_align: Clutter.ActorAlign.CENTER,
        }));
        this._emptyBox.add_child(new St.Label({
            text: 'Inicie uma música ou vídeo em qualquer player MPRIS',
            style_class: 'bi-media-album',
            x_align: Clutter.ActorAlign.CENTER,
        }));
        overlay.add_child(this._emptyBox);

        // Right-side vertical player switcher (Dux Shell touch)
        this._switcherBox = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            style_class: 'bi-media-switcher',
            x_align: Clutter.ActorAlign.END,
            y_align: Clutter.ActorAlign.CENTER,
            x_expand: true,
            y_expand: true,
        });
        overlay.add_child(this._switcherBox);

        this.applyPalette(palette);
        this.update();
    }

    _makeCtrlBtn(iconName, accessibleName, onClick) {
        const btn = new St.Button({
            style_class: 'bi-media-ctrl-btn',
            can_focus: true,
            accessible_name: accessibleName,
            child: new St.Icon({icon_name: iconName, icon_size: 17}),
        });
        btn.connect('clicked', onClick);
        return btn;
    }

    applyPalette(palette) {
        this._palette = palette;
        const fgOnAccent = contrastOnHex(palette.accent);
        this._playBtn.set_style(
            `background-color: ${palette.accent}; color: ${fgOnAccent};`
        );
        this._bgCanvas.queue_repaint();
        this._coverCanvas.queue_repaint();
        this._waveCanvas.queue_repaint();
        this._updateControlStates();
    }

    setVisible(visible) {
        this._visible = visible;
        if (visible) {
            this._mpris.activePlayer?.fetchPosition();
            this._syncTick();
        } else {
            this._stopTick();
        }
    }

    _syncTick() {
        const playing = this._visible && this._mpris.activePlayer?.status === 'Playing';
        if (playing && !this._tickId) {
            this._tickId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 42, () => {
                if (!this._visible || this._mpris.activePlayer?.status !== 'Playing') {
                    this._tickId = 0;
                    return GLib.SOURCE_REMOVE;
                }
                this._phase = (this._phase + 0.16) % (Math.PI * 200);
                this._updateTimeLabels();
                this._waveCanvas.queue_repaint();
                return GLib.SOURCE_CONTINUE;
            });
        } else if (!playing) {
            this._stopTick();
        }
    }

    _stopTick() {
        if (this._tickId) {
            GLib.Source.remove(this._tickId);
            this._tickId = 0;
        }
    }

    update() {
        const player = this._mpris.activePlayer;
        const hasPlayer = Boolean(player);
        this._playerBox.visible = hasPlayer;
        this._emptyBox.visible = !hasPlayer;
        this._rebuildSwitcher();

        if (!hasPlayer) {
            this._clearArt();
            this._stopTick();
            this._bgCanvas.queue_repaint();
            return;
        }

        this._titleLabel.text = player.title || player.identity || 'Reproduzindo';
        this._artistLabel.text = player.artist || player.identity || '';
        this._artistLabel.visible = Boolean(this._artistLabel.text);
        this._albumLabel.text = player.album || '';
        this._albumLabel.visible = Boolean(this._albumLabel.text);
        this._playIcon.icon_name = player.status === 'Playing'
            ? 'media-playback-pause-symbolic' : 'media-playback-start-symbolic';

        this._updateControlStates();
        this._updateTimeLabels();
        this._waveCanvas.queue_repaint();
        this._syncTick();

        const artUrl = player.artUrl || '';
        if (artUrl !== this._artUrlLoaded) {
            this._artUrlLoaded = artUrl;
            this._loadArt(artUrl);
        }
    }

    _updateControlStates() {
        const player = this._mpris.activePlayer;
        if (!player) return;
        const accent = this._palette.accent;
        const muted = 'rgba(240, 244, 248, 0.72)';
        this._shuffleBtn.set_style(`color: ${player.shuffle ? accent : muted};`);
        this._loopIcon.icon_name = player.loopStatus === 'Track'
            ? 'media-playlist-repeat-song-symbolic' : 'media-playlist-repeat-symbolic';
        this._loopBtn.set_style(`color: ${player.loopStatus !== 'None' ? accent : muted};`);
    }

    _updateTimeLabels() {
        const player = this._mpris.activePlayer;
        if (!player) return;
        this._elapsedLabel.text = formatTime(player.currentPositionUs());
        this._durationLabel.text = player.lengthUs > 0 ? formatTime(player.lengthUs) : '--:--';
    }

    _rebuildSwitcher() {
        this._switcherBox.destroy_all_children();
        const players = this._mpris.players;
        if (players.length <= 1) {
            this._switcherBox.visible = false;
            return;
        }
        this._switcherBox.visible = true;
        const active = this._mpris.activePlayer;
        for (const p of players.slice(0, 5)) {
            const isActive = active && p.busName === active.busName;
            const btn = new St.Button({
                style_class: 'bi-media-switch-btn',
                can_focus: true,
                accessible_name: p.identity,
                child: new St.Icon({icon_name: playerIconName(p), icon_size: 14}),
            });
            if (isActive) {
                btn.set_style(
                    `background-color: ${hexToRgbaCss(this._palette.accent, 0.30)}; ` +
                    `border-color: ${hexToRgbaCss(this._palette.accent, 0.75)}; ` +
                    `color: ${this._palette.accent};`
                );
            }
            btn.connect('clicked', () => this._mpris.selectPlayer(p.busName));
            this._switcherBox.add_child(btn);
        }
    }

    _clearArt() {
        this._artUrlLoaded = '';
        this._artCancel?.cancel();
        this._artCancel = null;
        if (this._bgSurface) {
            this._bgSurface.finish();
            this._bgSurface = null;
        }
        if (this._coverSurface) {
            this._coverSurface.finish();
            this._coverSurface = null;
        }
    }

    _loadArt(artUrl) {
        this._artCancel?.cancel();
        this._artCancel = new Gio.Cancellable();
        const cancel = this._artCancel;

        if (!artUrl) {
            this._clearArt();
            this._bgCanvas.queue_repaint();
            this._coverCanvas.queue_repaint();
            return;
        }

        if (artUrl.startsWith('file://')) {
            try {
                const path = Gio.File.new_for_uri(artUrl).get_path();
                if (path && GLib.file_test(path, GLib.FileTest.IS_REGULAR))
                    this._decodeArtFile(path, artUrl);
            } catch {
                // Ignore invalid file URI.
            }
            return;
        }

        if (artUrl.startsWith('http://') || artUrl.startsWith('https://')) {
            const hash = GLib.compute_checksum_for_string(GLib.ChecksumType.SHA256, artUrl, -1).slice(0, 20);
            const cached = GLib.build_filenamev([this._cacheDir, `${hash}.img`]);
            if (GLib.file_test(cached, GLib.FileTest.IS_REGULAR)) {
                this._decodeArtFile(cached, artUrl);
                return;
            }
            const msg = Soup.Message.new('GET', artUrl);
            if (!msg) return;
            this._soup.send_and_read_async(msg, GLib.PRIORITY_DEFAULT, cancel, (sess, res) => {
                if (cancel.is_cancelled() || artUrl !== this._artUrlLoaded) return;
                try {
                    const bytes = sess.send_and_read_finish(res);
                    if (!bytes || msg.status_code < 200 || msg.status_code >= 300) return;
                    const data = bytes.get_data();
                    if (!data || data.length > 8 * 1024 * 1024) return;
                    GLib.file_set_contents(cached, data);
                    this._decodeArtFile(cached, artUrl);
                } catch {
                    // Ignore network failure for album art.
                }
            });
        }
    }

    _decodeArtFile(path, expectedUrl) {
        if (expectedUrl !== this._artUrlLoaded)
            return;
        try {
            const coverPng = GLib.build_filenamev([this._cacheDir, 'active-cover.png']);
            const bgPng = GLib.build_filenamev([this._cacheDir, 'active-bg.png']);

            // High-res crisp square cover
            const raw = GdkPixbuf.Pixbuf.new_from_file_at_scale(path, 256, 256, true);
            const rw = raw.get_width();
            const rh = raw.get_height();
            const side = Math.min(rw, rh);
            const sq = raw.new_subpixbuf(Math.floor((rw - side) / 2), Math.floor((rh - side) / 2), side, side);
            const cover = sq.scale_simple(COVER_SIZE * 2, COVER_SIZE * 2, GdkPixbuf.InterpType.BILINEAR);
            cover.savev(coverPng, 'png', [], []);

            // Tiny blurred backdrop texture (22x14 bilinear upscale gives ultra-smooth Gaussian look)
            const tiny = raw.scale_simple(24, 15, GdkPixbuf.InterpType.BILINEAR);
            tiny.savev(bgPng, 'png', [], []);

            if (this._coverSurface) this._coverSurface.finish();
            if (this._bgSurface) this._bgSurface.finish();
            this._coverSurface = Cairo.ImageSurface.createFromPNG(coverPng);
            this._bgSurface = Cairo.ImageSurface.createFromPNG(bgPng);

            this._bgCanvas.queue_repaint();
            this._coverCanvas.queue_repaint();
        } catch (error) {
            console.warn(`Bocchi Island (art): ${error.message}`);
        }
    }

    _drawBackdrop(area) {
        const cr = area.get_context();
        const [w, h] = area.get_surface_size();
        const pal = this._palette;

        cr.save();
        roundedRect(cr, 0, 0, w, h, 18);
        cr.clip();

        if (this._bgSurface) {
            const sw = this._bgSurface.getWidth();
            const sh = this._bgSurface.getHeight();
            cr.save();
            cr.scale(w / sw, h / sh);
            cr.setSourceSurface(this._bgSurface, 0, 0);
            cr.getSource().setFilter(Cairo.Filter.BILINEAR);
            cr.paint();
            cr.restore();

            // Rich soft vignette scrim so white text & controls stay crisp on bright covers
            const scrim = new Cairo.LinearGradient(0, 0, 0, h);
            scrim.addColorStopRGBA(0.0, 0.06, 0.08, 0.12, 0.34);
            scrim.addColorStopRGBA(0.55, 0.06, 0.08, 0.12, 0.46);
            scrim.addColorStopRGBA(1.0, 0.05, 0.07, 0.10, 0.68);
            cr.setSource(scrim);
            cr.paint();
        } else {
            const [dr, dg, db] = hexToRgb(pal.deep);
            const [cr1, cg1, cb1] = hexToRgb(pal.card);
            const [ar, ag, ab] = hexToRgb(pal.accent);
            const bg = new Cairo.LinearGradient(0, 0, w, h);
            bg.addColorStopRGBA(0, cr1, cg1, cb1, 1);
            bg.addColorStopRGBA(1, dr, dg, db, 1);
            cr.setSource(bg);
            cr.paint();

            const glow = new Cairo.RadialGradient(w * 0.5, h * 0.35, 10, w * 0.5, h * 0.35, w * 0.52);
            glow.addColorStopRGBA(0, ar, ag, ab, 0.24);
            glow.addColorStopRGBA(1, ar, ag, ab, 0.0);
            cr.setSource(glow);
            cr.paint();
        }

        // Subtle inner glass rim
        roundedRect(cr, 0.5, 0.5, w - 1, h - 1, 18);
        cr.setSourceRGBA(1, 1, 1, 0.12);
        cr.setLineWidth(1);
        cr.stroke();

        cr.restore();
        cr.$dispose();
    }

    _drawCover(area) {
        const cr = area.get_context();
        const [w, h] = area.get_surface_size();
        const cx = w / 2;
        const cy = h / 2;
        const r = COVER_SIZE / 2;
        const [ar, ag, ab] = hexToRgb(this._palette.accent);

        // Soft drop shadow halo
        const shadow = new Cairo.RadialGradient(cx, cy + 2, r * 0.78, cx, cy + 2, r + 6);
        shadow.addColorStopRGBA(0, 0, 0, 0, 0.42);
        shadow.addColorStopRGBA(1, 0, 0, 0, 0.0);
        cr.setSource(shadow);
        cr.arc(cx, cy + 2, r + 6, 0, Math.PI * 2);
        cr.fill();

        cr.save();
        cr.arc(cx, cy, r, 0, Math.PI * 2);
        cr.clip();

        if (this._coverSurface) {
            const sw = this._coverSurface.getWidth();
            const sh = this._coverSurface.getHeight();
            cr.translate(cx - r, cy - r);
            cr.scale((r * 2) / sw, (r * 2) / sh);
            cr.setSourceSurface(this._coverSurface, 0, 0);
            cr.getSource().setFilter(Cairo.Filter.BILINEAR);
            cr.paint();
        } else {
            const [cr1, cg1, cb1] = hexToRgb(this._palette.cardAlt);
            cr.setSourceRGBA(cr1, cg1, cb1, 0.95);
            cr.paint();
            // Minimalist vinyl center dot
            cr.setSourceRGBA(ar, ag, ab, 0.45);
            cr.arc(cx, cy, r * 0.36, 0, Math.PI * 2);
            cr.fill();
        }
        cr.restore();

        // Crisp accent ring around circular cover (exact Dux Shell look)
        cr.arc(cx, cy, r - 0.5, 0, Math.PI * 2);
        cr.setSourceRGBA(ar, ag, ab, 0.72);
        cr.setLineWidth(2);
        cr.stroke();

        cr.$dispose();
    }

    _drawWave(area) {
        const cr = area.get_context();
        const [w, h] = area.get_surface_size();
        const mid = h / 2;
        const pad = 8;
        const trackW = Math.max(10, w - pad * 2);
        const player = this._mpris.activePlayer;
        const ratio = player && player.lengthUs > 0
            ? Math.min(1, Math.max(0, player.currentPositionUs() / player.lengthUs))
            : 0;
        const thumbX = pad + trackW * ratio;
        const playing = player?.status === 'Playing';
        const [ar, ag, ab] = hexToRgb(this._palette.accent);

        // Unplayed track (right of thumb)
        cr.setLineCap(Cairo.LineCap.ROUND);
        cr.setLineWidth(2.6);
        cr.setSourceRGBA(1, 1, 1, 0.28);
        cr.moveTo(thumbX + 4, mid);
        cr.lineTo(pad + trackW, mid);
        cr.stroke();

        // Played wavy squiggle (left of thumb) with smoothstep taper at both ends
        if (thumbX > pad + 2) {
            const amp = playing ? 4.2 : 1.8;
            const freq = 0.24;
            cr.setLineWidth(2.8);
            cr.setSourceRGBA(ar, ag, ab, 0.98);
            cr.moveTo(pad, mid);
            const endX = Math.max(pad, thumbX - 5);
            for (let x = pad + 1; x <= endX; x += 1) {
                const tIn = Math.min(1, (x - pad) / 16);
                const tOut = Math.min(1, (endX - x) / 12);
                const t = Math.min(tIn, tOut);
                const env = t * t * (3 - 2 * t);
                const y = mid + Math.sin((x - pad) * freq - this._phase) * amp * env;
                cr.lineTo(x, y);
            }
            cr.stroke();
        }

        // Vertical pill thumb handle (Dux Shell / Material 3 style)
        roundedRect(cr, thumbX - 2, mid - 8, 4, 16, 2);
        cr.setSourceRGBA(ar, ag, ab, 1.0);
        cr.fill();
        roundedRect(cr, thumbX - 1, mid - 6, 2, 12, 1);
        cr.setSourceRGBA(1, 1, 1, 0.55);
        cr.fill();

        cr.$dispose();
    }

    destroy() {
        this._stopTick();
        this._clearArt();
        this._soup?.abort();
        this._soup = null;
        this.actor.destroy();
    }
}
