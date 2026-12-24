import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Pango from 'gi://Pango';
import St from 'gi://St';

import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';

import {GlassSurface} from '../../bento/glassSurface.js';
import {RoundedClipEffect} from '../../bento/roundedClip.js';
import {bindTactileButton} from '../../bento/tactile.js';
import {contrastOnHex, hexToRgbaCss} from '../../palette.js';

const MAX_ACTIONS = 3;
const COLLAPSED_BODY_CHARS = 104;
const EXPANDED_BODY_CHARS = 360;
const AVATAR_SIZE = 44;
const AVATAR_RADIUS = 13;
const BADGE_SIZE = 19;

function animationsEnabled() {
    try {
        return St.Settings.get().enable_animations !== false;
    } catch {
        return true;
    }
}

function pad2(n) {
    return String(n).padStart(2, '0');
}

function formatToastTime(datetime) {
    if (!datetime)
        return 'agora';
    try {
        const dtSec = datetime.to_unix();
        const now = new Date();
        const nowSec = Math.floor(now.getTime() / 1000);
        const diff = Math.max(0, nowSec - dtSec);
        if (diff < 60)
            return 'agora';
        if (diff < 3600)
            return `${Math.floor(diff / 60)}m`;
        if (datetime.get_year() === now.getFullYear() &&
            datetime.get_month() === now.getMonth() + 1 &&
            datetime.get_day_of_month() === now.getDate())
            return `${pad2(datetime.get_hour())}:${pad2(datetime.get_minute())}`;
        return `${pad2(datetime.get_day_of_month())}/${pad2(datetime.get_month())}`;
    } catch {
        return 'agora';
    }
}

function isSymbolicGIcon(gicon) {
    if (!gicon)
        return false;
    if (gicon instanceof Gio.ThemedIcon) {
        const names = gicon.get_names();
        return names.some(n => n.endsWith('-symbolic'));
    }
    return false;
}

function isBitmapGIcon(gicon) {
    if (!gicon)
        return false;
    return !(gicon instanceof Gio.ThemedIcon);
}

function giconsEqual(a, b) {
    if (!a || !b)
        return false;
    if (a === b)
        return true;
    try {
        return a.equal(b);
    } catch {
        return false;
    }
}

function isRedundantAppName(appName, title) {
    if (!appName || !title)
        return true;
    const norm = s => s.toLowerCase().replace(/(-app|\.desktop)/g, '').replace(/[^a-z0-9]+/g, '');
    const a = norm(appName);
    const t = norm(title);
    if (!a || !t)
        return true;
    return a === t || t.startsWith(a) || a.startsWith(t);
}

function stripHtmlTags(text) {
    return String(text || '')
        .replace(/<[^>]+>/g, '')
        .replace(/&amp;/g, '&')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"')
        .replace(/&#39;/g, "'");
}

function cleanBodyText(raw, useMarkup, maxLen) {
    const plain = useMarkup ? stripHtmlTags(raw) : String(raw || '');
    const collapsed = plain.replace(/\s+/g, ' ').trim();
    if (collapsed.length <= maxLen)
        return collapsed;
    return `${collapsed.slice(0, maxLen - 1).trimEnd()}…`;
}

export const BocchiNotificationBanner = GObject.registerClass(
class BocchiNotificationBanner extends St.Widget {
    _init(notification, palette, {onExpire} = {}) {
        super._init({
            style_class: 'bocchi-toast-outer',
            accessible_role: Atk.Role.NOTIFICATION,
            layout_manager: new Clutter.BinLayout(),
            reactive: true,
            track_hover: true,
            can_focus: false,
            x_expand: false,
            y_expand: false,
        });

        this.notification = notification;
        this._source = notification?.source ?? null;
        this._palette = palette;
        this._onExpire = onExpire;
        this.expanded = false;
        this._destroyed = false;
        this._actions = new Map();
        this._actionButtons = [];
        this._settleTimerId = 0;
        this._countdownActive = false;
        this._iconState = {symbolic: true, isBitmap: false, hasBadge: false};

        this._host = new St.Widget({
            layout_manager: new Clutter.BinLayout(),
            style_class: 'bocchi-toast-host',
            reactive: false,
        });
        this.add_child(this._host);

        this._surface = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            style_class: 'bocchi-toast-surface',
            reactive: false,
        });
        this._host.add_child(this._surface);

        this._glass = new GlassSurface({
            surface: this._surface,
            host: this._host,
            radius: 20,
            blurRadius: 34,
            alphaDark: 0.68,
            alphaOled: 0.80,
            alphaLight: 0.88,
        });

        this._buildContent();
        this._bindNotification();
        this._refreshAll();
        this.applyPalette(palette);

        this.connect('notify::hover', () => this._onHoverChanged());
        this.connect('button-press-event', (_actor, event) => {
            if (event.get_button() === Clutter.BUTTON_SECONDARY) {
                this._onExpire?.();
                return Clutter.EVENT_STOP;
            }
            return Clutter.EVENT_PROPAGATE;
        });

        // Re-sync glass refraction after MessageTray's entrance transition settles.
        this._settleTimerId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 260, () => {
            this._settleTimerId = 0;
            this.syncGlass();
            return GLib.SOURCE_REMOVE;
        });

        this.connect('destroy', () => this._cleanup());
    }

    _buildContent() {
        const mainRow = new St.BoxLayout({
            style_class: 'bocchi-toast-main',
            x_expand: true,
            y_align: Clutter.ActorAlign.START,
        });

        this._hitBtn = new St.Button({
            style_class: 'bocchi-toast-hit',
            can_focus: true,
            x_expand: true,
            x_align: Clutter.ActorAlign.FILL,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._hitBtn.connect('clicked', () => {
            try {
                this.notification?.activate();
            } catch {
                // Notification may already be dismissed.
            }
        });

        const hitBox = new St.BoxLayout({
            style_class: 'bocchi-toast-hit-box',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });

        // Left: 44x44 Bento icon/avatar tile + optional 19x19 circular app badge
        this._iconWrap = new St.Widget({
            layout_manager: new Clutter.FixedLayout(),
            width: AVATAR_SIZE + 3,
            height: AVATAR_SIZE + 3,
            y_align: Clutter.ActorAlign.CENTER,
        });

        this._iconClipEffect = new RoundedClipEffect(AVATAR_RADIUS);
        this._iconActor = new St.Icon({
            icon_size: 20,
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._iconTile = new St.Bin({
            style_class: 'bocchi-toast-icon-tile',
            width: AVATAR_SIZE,
            height: AVATAR_SIZE,
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
            clip_to_allocation: true,
            child: this._iconActor,
        });
        this._iconTile.set_position(0, 1);
        this._iconWrap.add_child(this._iconTile);

        this._appBadgeIcon = new St.Icon({
            icon_size: 12,
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._appBadge = new St.Bin({
            style_class: 'bocchi-toast-app-badge',
            width: BADGE_SIZE,
            height: BADGE_SIZE,
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
            clip_to_allocation: true,
            visible: false,
            child: this._appBadgeIcon,
        });
        this._appBadge.set_position(AVATAR_SIZE - BADGE_SIZE + 3, AVATAR_SIZE - BADGE_SIZE + 3);
        this._iconWrap.add_child(this._appBadge);

        // Middle: meta row (App · time [Urgente]) + Title + Body
        const textCol = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            style_class: 'bocchi-toast-text',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });

        this._metaRow = new St.BoxLayout({
            style_class: 'bocchi-toast-meta',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._appLbl = new St.Label({
            text: '',
            style_class: 'bocchi-toast-app',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._appLbl.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        this._dotLbl = new St.Label({
            text: '·',
            style_class: 'bocchi-toast-dot',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._timeLbl = new St.Label({
            text: '',
            style_class: 'bocchi-toast-time',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._urgentLbl = new St.Label({
            text: 'URGENTE',
            style_class: 'bocchi-toast-urgent',
            y_align: Clutter.ActorAlign.CENTER,
            visible: false,
        });
        this._metaRow.add_child(this._appLbl);
        this._metaRow.add_child(this._dotLbl);
        this._metaRow.add_child(this._timeLbl);
        this._metaRow.add_child(this._urgentLbl);
        textCol.add_child(this._metaRow);

        this._titleLbl = new St.Label({
            text: '',
            style_class: 'bocchi-toast-title',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._titleLbl.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        textCol.add_child(this._titleLbl);

        this._bodyLbl = new St.Label({
            text: '',
            style_class: 'bocchi-toast-body',
            x_expand: true,
            visible: false,
        });
        // Disable single-line ellipsize so Pango line_wrap allocates exact line height.
        this._bodyLbl.clutter_text.line_wrap = true;
        this._bodyLbl.clutter_text.line_wrap_mode = Pango.WrapMode.WORD_CHAR;
        this._bodyLbl.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
        textCol.add_child(this._bodyLbl);

        hitBox.add_child(this._iconWrap);
        hitBox.add_child(textCol);
        this._hitBtn.set_child(hitBox);
        mainRow.add_child(this._hitBtn);

        // Right: circular tactile close button
        this._closeBtn = bindTactileButton(new St.Button({
            style_class: 'bocchi-toast-close',
            can_focus: true,
            y_align: Clutter.ActorAlign.START,
            accessible_name: 'Dispensar notificação',
            child: new St.Icon({
                icon_name: 'window-close-symbolic',
                icon_size: 11,
            }),
        }), {hoverScale: 1.10, pressScale: 0.88});
        this._closeBtn.connect('clicked', () => {
            try {
                this.notification?.destroy(MessageTray.NotificationDestroyedReason.DISMISSED);
            } catch {
                // Already dismissed.
            }
        });
        this._closeBtn.connect('notify::hover', () => this._syncCloseStyle());
        mainRow.add_child(this._closeBtn);

        this._surface.add_child(mainRow);

        // Optional tonal action buttons row
        this._actionsRow = new St.BoxLayout({
            style_class: 'bocchi-toast-actions',
            x_expand: true,
            visible: false,
        });
        this._surface.add_child(this._actionsRow);

        // Subtle 2px OKLCH lifetime progress hairline at the bottom
        this._progressTrack = new St.Widget({
            style_class: 'bocchi-toast-progress-track',
            layout_manager: new Clutter.FixedLayout(),
            x_expand: true,
            height: 2,
            clip_to_allocation: true,
        });
        this._progressFill = new St.Widget({
            style_class: 'bocchi-toast-progress-fill',
            height: 2,
            width: 356,
        });
        this._progressTrack.add_child(this._progressFill);
        this._progressTrack.connect('notify::allocation', () => {
            if (this._destroyed || this._countdownActive)
                return;
            const w = Math.round(this._progressTrack.get_allocation_box().get_width());
            if (w > 0)
                this._progressFill.width = w;
        });
        this._surface.add_child(this._progressTrack);
    }

    _bindNotification() {
        const n = this.notification;
        if (!n)
            return;
        n.connectObject(
            'notify::title', () => this._syncText(),
            'notify::body', () => this._syncText(),
            'notify::use-body-markup', () => this._syncText(),
            'notify::datetime', () => this._syncText(),
            'notify::gicon', () => {
                this._syncIcons();
                this._syncColors();
            },
            'notify::urgency', () => {
                this._syncText();
                this._syncColors();
            },
            'action-added', (_obj, action) => this._addAction(action),
            'action-removed', (_obj, action) => this._removeAction(action),
            'destroy', () => {
                this.notification = null;
            },
            this
        );

        if (this._source) {
            this._source.connectObject(
                'notify::title', () => this._syncText(),
                'notify::icon', () => {
                    this._syncIcons();
                    this._syncColors();
                },
                this
            );
        }

        const actions = Array.isArray(n.actions) ? n.actions : [];
        for (const action of actions)
            this._addAction(action);
    }

    _refreshAll() {
        this._syncIcons();
        this._syncText();
    }

    _syncIcons() {
        const n = this.notification;
        const src = this._source;
        const notifIcon = n?.gicon ?? null;
        const sourceIcon = src?.icon ?? null;

        let mainIcon = notifIcon ?? sourceIcon;
        let showBadge = false;

        if (notifIcon && sourceIcon && !giconsEqual(notifIcon, sourceIcon))
            showBadge = true;

        if (!mainIcon)
            mainIcon = new Gio.ThemedIcon({name: 'preferences-system-notifications-symbolic'});

        const symbolic = isSymbolicGIcon(mainIcon);
        const isBitmap = isBitmapGIcon(mainIcon);

        this._iconState = {symbolic, isBitmap, hasBadge: showBadge};
        this._iconActor.gicon = mainIcon;
        this._iconActor.icon_size = isBitmap ? AVATAR_SIZE : (symbolic ? 20 : 30);

        const hasClip = Boolean(this._iconTile.get_effect('bocchi-avatar-clip'));
        if (isBitmap && !hasClip)
            this._iconTile.add_effect_with_name('bocchi-avatar-clip', this._iconClipEffect);
        else if (!isBitmap && hasClip)
            this._iconTile.remove_effect_by_name('bocchi-avatar-clip');

        if (showBadge && sourceIcon) {
            this._appBadgeIcon.gicon = sourceIcon;
            this._appBadgeIcon.icon_size = isSymbolicGIcon(sourceIcon) ? 11 : 13;
            this._appBadge.visible = true;
        } else {
            this._appBadge.visible = false;
        }
    }

    _syncText() {
        const n = this.notification;
        const appName = (this._source?.title || '').trim();
        const rawTitle = (n?.title || appName || 'Notificação').trim();
        const isCritical = n?.urgency === MessageTray.Urgency.CRITICAL;

        const showApp = Boolean(appName) && !isRedundantAppName(appName, rawTitle);
        this._appLbl.text = showApp ? appName : '';
        this._appLbl.visible = showApp;
        this._dotLbl.visible = showApp;
        this._timeLbl.text = formatToastTime(n?.datetime);
        this._urgentLbl.visible = isCritical;

        this._titleLbl.text = rawTitle;

        const budget = this.expanded ? EXPANDED_BODY_CHARS : COLLAPSED_BODY_CHARS;
        const bodyClean = cleanBodyText(n?.body, Boolean(n?.useBodyMarkup), budget);
        this._bodyLbl.text = bodyClean;
        this._bodyLbl.visible = bodyClean.length > 0;

        this._progressTrack.visible = !isCritical;
        this.syncGlass();
    }

    _addAction(action) {
        if (!action || this._actions.has(action) || this._actions.size >= MAX_ACTIONS)
            return;

        const btn = bindTactileButton(new St.Button({
            label: action.label || 'Abrir',
            style_class: 'bocchi-toast-action-btn',
            can_focus: true,
            x_expand: true,
        }), {hoverScale: 1.02, pressScale: 0.96});
        btn.connect('clicked', () => {
            try {
                action.activate();
            } catch {
                // Action may already be invalid.
            }
        });
        btn.connect('notify::hover', () => this._syncActionBtnStyle(btn));

        this._actions.set(action, btn);
        this._actionButtons.push(btn);
        this._actionsRow.add_child(btn);
        this._actionsRow.visible = this._actionButtons.length > 0;
        this._syncActionBtnStyle(btn);
        this.syncGlass();
    }

    _removeAction(action) {
        const btn = this._actions.get(action);
        if (!btn)
            return;
        this._actions.delete(action);
        this._actionButtons = this._actionButtons.filter(b => b !== btn);
        btn.destroy();
        this._actionsRow.visible = this._actionButtons.length > 0;
        this.syncGlass();
    }

    expand(_animate = true) {
        if (this.expanded)
            return;
        this.expanded = true;
        this._syncText();
        this.syncGlass();
    }

    unexpand(_animate = true) {
        if (!this.expanded)
            return;
        this.expanded = false;
        this._syncText();
        this.syncGlass();
    }

    startCountdown(durationMs) {
        if (this._destroyed || !this._progressTrack.visible)
            return;
        if (!(durationMs > 0))
            return;
        this._countdownActive = true;
        const trackW = Math.round(this._progressTrack.get_allocation_box().get_width()) || 356;
        this._progressFill.remove_all_transitions();
        this._progressFill.width = trackW;
        if (!animationsEnabled())
            return;
        this._progressFill.ease({
            width: 0,
            duration: durationMs,
            mode: Clutter.AnimationMode.LINEAR,
        });
    }

    pauseCountdown() {
        if (this._destroyed || !this._progressFill)
            return;
        const curW = Math.round(this._progressFill.width);
        this._progressFill.remove_all_transitions();
        this._progressFill.width = curW;
    }

    clearCountdown() {
        if (this._destroyed || !this._progressFill)
            return;
        this._countdownActive = false;
        this._progressFill.remove_all_transitions();
    }

    setGlassSuppressed(suppressed) {
        if (this._destroyed)
            return;
        this._glass?.setSuppressed(suppressed);
        this._syncSurfaceStyle();
        if (!suppressed) {
            this._glass?.syncGeometry();
            this.syncGlass();
            if (this._settleTimerId) {
                GLib.Source.remove(this._settleTimerId);
                this._settleTimerId = 0;
            }
            this._settleTimerId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 140, () => {
                this._settleTimerId = 0;
                if (!this._destroyed)
                    this._glass?.syncGeometry();
                return GLib.SOURCE_REMOVE;
            });
        }
    }

    syncGlass() {
        if (!this._destroyed)
            this._glass?._scheduleSync?.();
    }

    _onHoverChanged() {
        if (this._destroyed)
            return;
        this._syncSurfaceStyle();
        if (this.hover)
            this.pauseCountdown();
    }

    applyPalette(pal) {
        this._palette = pal;
        if (!pal || this._destroyed)
            return;
        this._glass?.applyPalette(pal);
        this._syncSurfaceStyle();
        this._syncColors();
    }

    _syncSurfaceStyle() {
        const pal = this._palette;
        if (!pal || this._destroyed)
            return;

        const isCritical = this.notification?.urgency === MessageTray.Urgency.CRITICAL;
        const hovered = this.hover;
        const accent = pal.accent || '#88bbe4';

        // Preserve GlassSurface background while enriching the border rim for hover & critical states.
        // Check user surface preference (not transient slide-in suppression) so the toast never flashes solid opaque.
        const mode = this._glass?._surfaceMode ?? 'glass';
        const highContrast = Boolean(St.Settings.get().high_contrast);
        const glass = mode !== 'solid' && !highContrast;
        let bg;
        if (!glass)
            bg = pal.surface;
        else if (pal.light)
            bg = hexToRgbaCss(pal.surface, 0.88);
        else if (mode === 'oled')
            bg = hexToRgbaCss(pal.deep || pal.surface, 0.80);
        else
            bg = hexToRgbaCss(pal.surface, 0.68);

        let border;
        if (isCritical)
            border = hexToRgbaCss(accent, pal.light ? 0.65 : 0.58);
        else if (hovered)
            border = hexToRgbaCss(accent, pal.light ? 0.42 : 0.36);
        else
            border = hexToRgbaCss(pal.fg, pal.light ? 0.14 : 0.15);

        this._surface.set_style(
            `background-color: ${bg}; border: 1px solid ${border}; border-radius: 20px;`
        );
    }

    _syncCloseStyle() {
        const pal = this._palette;
        if (!pal || !this._closeBtn || this._destroyed)
            return;
        const hovered = this._closeBtn.hover;
        const bg = hovered
            ? hexToRgbaCss(pal.fg, pal.light ? 0.14 : 0.14)
            : hexToRgbaCss(pal.fg, pal.light ? 0.05 : 0.055);
        const fg = hovered ? pal.fg : hexToRgbaCss(pal.muted, 0.82);
        this._closeBtn.set_style(`background-color: ${bg}; color: ${fg};`);
    }

    _syncActionBtnStyle(btn) {
        const pal = this._palette;
        if (!pal || !btn || this._destroyed)
            return;
        const accent = pal.accent || '#88bbe4';
        const hovered = btn.hover;
        const bg = hovered
            ? hexToRgbaCss(accent, pal.light ? 0.28 : 0.24)
            : hexToRgbaCss(accent, pal.light ? 0.16 : 0.15);
        const border = hovered
            ? hexToRgbaCss(accent, pal.light ? 0.48 : 0.42)
            : hexToRgbaCss(accent, pal.light ? 0.26 : 0.24);
        btn.set_style(
            `background-color: ${bg}; color: ${pal.fg}; border: 1px solid ${border};`
        );
    }

    _syncColors() {
        const pal = this._palette;
        if (!pal || this._destroyed)
            return;
        const accent = pal.accent || '#88bbe4';
        const {symbolic, isBitmap} = this._iconState;

        if (isBitmap) {
            this._iconTile.set_style(
                `background-color: ${hexToRgbaCss(pal.deep || pal.surface, 0.55)};`
            );
        } else if (symbolic) {
            this._iconTile.set_style(
                `background-color: ${hexToRgbaCss(accent, pal.light ? 0.20 : 0.18)}; ` +
                `border: 1px solid ${hexToRgbaCss(accent, pal.light ? 0.32 : 0.28)}; ` +
                `color: ${accent};`
            );
        } else {
            this._iconTile.set_style(
                `background-color: ${hexToRgbaCss(pal.fg, pal.light ? 0.07 : 0.07)}; ` +
                `border: 1px solid ${hexToRgbaCss(pal.fg, pal.light ? 0.10 : 0.10)};`
            );
        }

        const badgeBg = pal.surface || '#1e222b';
        const badgeRing = hexToRgbaCss(pal.fg, pal.light ? 0.16 : 0.18);
        this._appBadge.set_style(
            `background-color: ${badgeBg}; border: 1.5px solid ${badgeRing}; color: ${accent};`
        );

        this._appLbl.set_style(`color: ${accent};`);
        this._dotLbl.set_style(`color: ${hexToRgbaCss(pal.muted, 0.55)};`);
        this._timeLbl.set_style(`color: ${hexToRgbaCss(pal.muted, 0.78)};`);
        this._urgentLbl.set_style(
            `background-color: ${accent}; color: ${contrastOnHex(accent)};`
        );
        this._titleLbl.set_style(`color: ${pal.fg};`);
        this._bodyLbl.set_style(`color: ${hexToRgbaCss(pal.muted, 0.92)};`);

        this._progressTrack.set_style(
            `background-color: ${hexToRgbaCss(pal.fg, pal.light ? 0.10 : 0.09)};`
        );
        this._progressFill.set_style(
            `background-color: ${hexToRgbaCss(accent, pal.light ? 0.78 : 0.72)};`
        );

        this._syncCloseStyle();
        for (const btn of this._actionButtons)
            this._syncActionBtnStyle(btn);
    }

    _cleanup() {
        if (this._destroyed)
            return;
        this._destroyed = true;
        if (this._settleTimerId) {
            GLib.Source.remove(this._settleTimerId);
            this._settleTimerId = 0;
        }
        this.notification?.disconnectObject(this);
        this._source?.disconnectObject(this);
        this.notification = null;
        this._source = null;
        this._actions.clear();
        this._actionButtons = [];
        this._glass?.destroy();
        this._glass = null;
    }
});
