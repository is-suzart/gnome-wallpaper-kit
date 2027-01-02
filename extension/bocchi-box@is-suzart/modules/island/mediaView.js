import Cairo from 'gi://cairo';
import Clutter from 'gi://Clutter';
import GdkPixbuf from 'gi://GdkPixbuf';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Pango from 'gi://Pango';
import Soup from 'gi://Soup?version=3.0';
import St from 'gi://St';
import {contrastOnHex, hexToRgb, hexToRgbaCss} from '../../palette.js';
import {HaloAnimator} from '../../bento/haloRing.js';
import {PlaybackBar} from '../../bento/playbackBar.js';
import {bindTactileButton} from '../../bento/tactile.js';

const HERO_W = 636;
const HERO_H = 354;
const COVER_SIZE = 104;

function roundedRect(cr, x, y, w, h, r) {
    const rad = Math.min(r, w / 2, h / 2);
    cr.newSubPath();
    cr.arc(x + w - rad, y + rad, rad, -Math.PI / 2, 0);
    cr.arc(x + w - rad, y + h - rad, rad, 0, Math.PI / 2);
    cr.arc(x + rad, y + h - rad, rad, Math.PI / 2, Math.PI);
    cr.arc(x + rad, y + rad, rad, Math.PI, Math.PI * 1.5);
    cr.closePath();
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

        // Circular album art with living Bocchi Halo ring (60fps only while open & playing)
        this._lastTrackKey = '';
        this._lastPlaying = false;
        this._coverCanvas = new St.DrawingArea({
            width: COVER_SIZE + 30,
            height: COVER_SIZE + 30,
            x_align: Clutter.ActorAlign.CENTER,
        });
        this._coverHalo = new HaloAnimator(this._coverCanvas, palette, {
            speed: 0.62,
            playing: false,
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

        this._playback = new PlaybackBar({
            width: 392,
            styleClass: 'bi-media-progress-row',
            timeClass: 'bi-media-time',
            accent: hexToRgb(palette.accent),
            onSeek: position => this._mpris.activePlayer?.seekTo(position),
        });
        this._playerBox.add_child(this._playback.actor);

        // Transport controls
        const controls = new St.BoxLayout({
            style_class: 'bi-media-controls',
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._shuffleBtn = this._makeCtrlBtn('media-playlist-shuffle-symbolic', 'Aleatório',
            () => this._mpris.activePlayer?.toggleShuffle());
        this._prevBtn = this._makeCtrlBtn('media-skip-backward-symbolic', 'Anterior', () => {
            this._coverHalo?.triggerFlare();
            this._mpris.activePlayer?.previous();
        });

        this._playIcon = new St.Icon({icon_name: 'media-playback-start-symbolic', icon_size: 22});
        this._playBtn = bindTactileButton(new St.Button({
            style_class: 'bi-media-play-btn',
            can_focus: true,
            accessible_name: 'Reproduzir ou pausar',
            child: this._playIcon,
        }), {hoverScale: 1.07, pressScale: 0.92});
        this._playBtn.connect('clicked', () => {
            this._coverHalo?.triggerFlare();
            this._mpris.activePlayer?.playPause();
        });

        this._nextBtn = this._makeCtrlBtn('media-skip-forward-symbolic', 'Próxima', () => {
            this._coverHalo?.triggerFlare();
            this._mpris.activePlayer?.next();
        });
        this._loopIcon = new St.Icon({icon_name: 'media-playlist-repeat-symbolic', icon_size: 16});
        this._loopBtn = bindTactileButton(new St.Button({
            style_class: 'bi-media-ctrl-btn',
            can_focus: true,
            accessible_name: 'Repetir',
            child: this._loopIcon,
        }), {hoverScale: 1.06, pressScale: 0.92});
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
        const btn = bindTactileButton(new St.Button({
            style_class: 'bi-media-ctrl-btn',
            can_focus: true,
            accessible_name: accessibleName,
            child: new St.Icon({icon_name: iconName, icon_size: 17}),
        }), {hoverScale: 1.06, pressScale: 0.92});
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
        this._coverHalo?.setPalette(palette);
        this._coverCanvas.queue_repaint();
        this._playback.setAccent(hexToRgb(palette.accent));
        this._updateControlStates();
    }

    setVisible(visible) {
        if (visible)
            this._mpris.activePlayer?.fetchPosition();
        this._coverHalo?.setVisible(visible);
        this._playback.setVisible(visible);
    }

    update() {
        const player = this._mpris.activePlayer;
        const hasPlayer = Boolean(player);
        this._playerBox.visible = hasPlayer;
        this._emptyBox.visible = !hasPlayer;
        this._rebuildSwitcher();

        if (!hasPlayer) {
            this._lastTrackKey = '';
            this._lastPlaying = false;
            this._coverHalo?.setPlaying(false);
            this._clearArt();
            this._playback.update(null);
            this._bgCanvas.queue_repaint();
            return;
        }

        const isPlaying = player.status === 'Playing';
        const trackKey = `${player.busName}:${player.trackId || player.title}`;
        if ((this._lastTrackKey && trackKey !== this._lastTrackKey) ||
            (this._lastTrackKey && isPlaying !== this._lastPlaying)) {
            this._coverHalo?.triggerFlare();
        }
        this._lastTrackKey = trackKey;
        this._lastPlaying = isPlaying;
        this._coverHalo?.setPlaying(isPlaying);

        this._titleLabel.text = player.title || player.identity || 'Reproduzindo';
        this._artistLabel.text = player.artist || player.identity || '';
        this._artistLabel.visible = Boolean(this._artistLabel.text);
        this._albumLabel.text = player.album || '';
        this._albumLabel.visible = Boolean(this._albumLabel.text);
        this._playIcon.icon_name = isPlaying
            ? 'media-playback-pause-symbolic' : 'media-playback-start-symbolic';

        this._updateControlStates();
        this._playback.update({
            key: trackKey,
            duration: player.lengthUs,
            playing: isPlaying,
            seekable: player.canSeek,
            readPosition: () => player.currentPositionUs(),
        });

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

        // Living Bocchi Halo aura, concentric flare waves, and rotating holographic OKLCH ring
        this._coverHalo?.drawRing(cr, cx, cy, r + 4.0, {
            lineWidth: 2.6,
            glowExtent: 10,
            flareExtent: 11,
        });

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

        // Subtle inner crystal bevel on circular cover edge
        cr.arc(cx, cy, r - 0.5, 0, Math.PI * 2);
        cr.setSourceRGBA(1, 1, 1, 0.22);
        cr.setLineWidth(1.2);
        cr.stroke();

        cr.$dispose();
    }

    destroy() {
        this._coverHalo?.destroy();
        this._coverHalo = null;
        this._playback.destroy();
        this._clearArt();
        this._soup?.abort();
        this._soup = null;
        this.actor.destroy();
    }
}
