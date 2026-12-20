import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Pango from 'gi://Pango';
import St from 'gi://St';
import {bindTactileButton} from '../../bento/tactile.js';
import {contrastOnHex, hexToRgbaCss} from '../../palette.js';
const COMPACT_ART = 30;
const EXPANDED_ART = 34;
const COMPACT_PLAY = 28;
const EXPANDED_PLAY = 30;
const ART_RADIUS = 10;
function styleDefaultArt(widget, palette) {
    widget.artIcon.visible = true;
    if (!palette)
        return;
    widget.artBox.set_style(
        `background-color: ${hexToRgbaCss(palette.accent, 0.24)}; border-radius: ${ART_RADIUS}px;`
    );
    widget.artIcon.set_style(`color: ${palette.accent};`);
}
/** Embedded slot: no permanent background or outline, only a hover/focus tint. */
function refreshTint(widget) {
    const pal = widget.palette;
    if (!pal || !widget.embedded)
        return;
    const active = widget.hovered || widget.focused;
    widget.actor.set_style(active
        ? `background-color: ${hexToRgbaCss(pal.accent, pal.light ? 0.18 : 0.16)};`
        : null);
}
/**
 * Builds the live MPRIS slot. Embedded widgets are compact (cover + play/pause,
 * title/artist only in the accessible tooltip); capsule widgets stay expanded.
 */
export function createMediaWidget({embedded, vertical, onOpenMedia, onPlayPause, onHover}) {
    const styleClass = embedded
        ? (vertical ? 'bd-media-compact-v' : 'bd-media-compact-h')
        : (vertical ? 'bd-media-capsule-v' : 'bd-media-capsule-h');

    const actor = new St.BoxLayout({
        orientation: vertical ? Clutter.Orientation.VERTICAL : Clutter.Orientation.HORIZONTAL,
        style_class: styleClass,
        x_align: !embedded && vertical ? Clutter.ActorAlign.FILL : Clutter.ActorAlign.CENTER,
        y_align: !embedded && !vertical ? Clutter.ActorAlign.FILL : Clutter.ActorAlign.CENTER,
        x_expand: !embedded && vertical,
        y_expand: !embedded && !vertical,
        visible: false,
    });

    const artSize = embedded ? COMPACT_ART : EXPANDED_ART;
    const artIcon = new St.Icon({
        icon_name: 'audio-x-generic-symbolic',
        icon_size: embedded ? 14 : 16,
        x_align: Clutter.ActorAlign.CENTER,
        y_align: Clutter.ActorAlign.CENTER,
    });
    const artBox = new St.Bin({
        style_class: 'bd-media-art',
        width: artSize,
        height: artSize,
        x_align: Clutter.ActorAlign.CENTER,
        y_align: Clutter.ActorAlign.CENTER,
        clip_to_allocation: true,
        child: artIcon,
    });
    const artBtn = new St.Button({
        style_class: 'bd-media-info-btn',
        can_focus: true,
        track_hover: true,
        x_align: Clutter.ActorAlign.CENTER,
        y_align: Clutter.ActorAlign.CENTER,
        accessible_name: 'Abrir controles de mídia',
    });

    let titleLbl = null;
    let artistLbl = null;
    if (embedded) {
        artBtn.set_child(artBox);
    } else {
        const infoRow = new St.BoxLayout({style: 'spacing: 7px;', y_align: Clutter.ActorAlign.CENTER});
        infoRow.add_child(artBox);
        const textCol = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            style_class: 'bd-media-text',
            y_align: Clutter.ActorAlign.CENTER,
        });
        titleLbl = new St.Label({text: '', style_class: 'bd-media-title'});
        titleLbl.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        artistLbl = new St.Label({text: '', style_class: 'bd-media-artist'});
        artistLbl.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        textCol.add_child(titleLbl);
        textCol.add_child(artistLbl);
        infoRow.add_child(textCol);
        artBtn.set_child(infoRow);
    }
    actor.add_child(artBtn);

    const playSize = embedded ? COMPACT_PLAY : EXPANDED_PLAY;
    const playIcon = new St.Icon({icon_name: 'media-playback-start-symbolic', icon_size: 13});
    const playBtn = bindTactileButton(new St.Button({
        style_class: 'bd-media-play',
        width: playSize,
        height: playSize,
        can_focus: true,
        track_hover: true,
        x_align: Clutter.ActorAlign.CENTER,
        y_align: Clutter.ActorAlign.CENTER,
        accessible_name: 'Reproduzir ou pausar',
        child: playIcon,
    }), {hoverScale: 1.09, pressScale: 0.90});
    actor.add_child(playBtn);

    const widget = {
        actor, artBtn, artBox, artIcon, titleLbl, artistLbl, playBtn, playIcon,
        embedded, palette: null, hovered: false, focused: false,
    };

    artBtn.connect('clicked', () => onOpenMedia?.());
    playBtn.connect('clicked', () => onPlayPause?.());

    for (const btn of [artBtn, playBtn]) {
        btn.connect('notify::hover', () => {
            widget.hovered = btn.hover;
            if (btn === artBtn)
                onHover?.(artBtn, btn.hover);
            refreshTint(widget);
        });
        btn.connect('key-focus-in', () => {
            widget.focused = true;
            onHover?.(btn, true);
            refreshTint(widget);
        });
        btn.connect('key-focus-out', () => {
            widget.focused = false;
            onHover?.(btn, false);
            refreshTint(widget);
        });
    }

    return widget;
}

export function fillMediaWidget(widget, player, palette) {
    const playing = player.status === 'Playing';
    if (widget.titleLbl)
        widget.titleLbl.text = player.title || '';
    if (widget.artistLbl) {
        widget.artistLbl.text = player.artist || player.identity || '';
        widget.artistLbl.visible = Boolean(widget.artistLbl.text);
    }
    widget.playIcon.icon_name = playing
        ? 'media-playback-pause-symbolic'
        : 'media-playback-start-symbolic';

    const who = [player.title, player.artist || player.identity].filter(Boolean).join(' — ');
    if (who) {
        widget.artBtn.accessible_name = `Mídia: ${who}. Abrir controles de mídia`;
        widget.playBtn.accessible_name = `${playing ? 'Pausar' : 'Reproduzir'}: ${player.title}`;
    }

    const artUrl = player.artUrl || '';
    let path = '';
    if (artUrl.startsWith('file://')) {
        const [resolved] = GLib.filename_from_uri(artUrl) ?? [''];
        path = resolved ?? '';
    }
    if (path && GLib.file_test(path, GLib.FileTest.IS_REGULAR)) {
        widget.artIcon.visible = false;
        widget.artBox.set_style(
            `background-image: url("${artUrl}"); background-size: cover; border-radius: ${ART_RADIUS}px;`
        );
    } else {
        styleDefaultArt(widget, palette);
    }

    styleMediaWidget(widget, palette);
}

export function styleMediaWidget(widget, palette) {
    if (!widget || !palette)
        return;
    widget.palette = palette;
    if (widget.embedded) {
        refreshTint(widget);
    } else {
        const rim = hexToRgbaCss(palette.accent, palette.light ? 0.48 : 0.52);
        widget.actor.set_style(`border: 1.5px solid ${rim};`);
    }
    if (widget.titleLbl)
        widget.titleLbl.set_style(`color: ${palette.fg};`);
    if (widget.artistLbl)
        widget.artistLbl.set_style(`color: ${palette.muted};`);
    widget.playBtn.set_style(
        `background-color: ${palette.accent}; color: ${contrastOnHex(palette.accent)};`
    );
    if (widget.artIcon.visible)
        styleDefaultArt(widget, palette);
}
